import fs from 'fs/promises';
import { createHash } from 'crypto';
import path from 'path';
import { createLogger, LogCategory } from '../logging';
import { CATEGORY_PRESETS, presetKeyForLearning } from '../../../modules/category/domain/categoryPresets';
import { isBareBrand, namingWordsOf } from '../../../modules/voiceProcessing/domain/categoryGuess';
import { CategoryLesson, CategoryLessons } from '../../../modules/transaction/domain/categoryLessons';
import { CategoryPattern, LearnedPatterns, LearningData } from './learningTypes';
import { readLearningFile, writeLearningFile } from './learningFiles';
import {
  historyEntryOf,
  lessonWordsByCategory,
  merchantCategories,
  teachesAnything,
  withLesson,
  withoutLessonsOf,
} from './categoryLessonStore';

export type { CategoryPattern, LearnedPatterns, LearningData, MerchantPattern } from './learningTypes';

const logger = createLogger(LogCategory.LEARNING);

/** A pattern counts once it has been used this many times: the AI prompt shows it, and it names a category (FT-138). */
export const MIN_PATTERN_USES = 2;

/** The history keeps the latest corrections only. */
const HISTORY_LIMIT = 1000;

/** Where one user's learning lives, and where it starts from while it has no file of its own (#758). */
interface StorePaths {
  /** The user's own files; none for a store that only reads the seed. */
  learningData?: string;
  patterns?: string;
  /** The files of the time learning was one for everybody (before #758), and whose they are. */
  legacyLearningData: string;
  legacyPatterns: string;
  learningDataSeed: string;
  patternsSeed: string;
}

/**
 * One user's learning (#758): their own files under `data/learning/<user>/`. A user without them starts from the files
 * of the time learning was shared — only if they taught something there (their id is in its history), so a newcomer
 * never gets another person's words and merchants — and from the seed otherwise. The first change writes the user's own
 * files; the shared ones are only read from then on.
 */
class UserLearning {
  /** Whether the shared files of before #758 are this user's to start from: read once, they are not written any more. */
  private ownsLegacy?: Promise<boolean>;
  /** The files are read, changed and written whole: one change at a time, or two at once lose one (FT-184). */
  private changes: Promise<unknown> = Promise.resolve();
  /**
   * The patterns last read, with the stamp of the file they came from (#308): a phrase asks for its words, guesses,
   * prompt and merchants, and the file is read once, not each time. A new stamp — this process or another wrote the
   * file — reads it again.
   */
  private patternsRead?: { stamp: string; patterns: LearnedPatterns };

  constructor(private readonly paths: StorePaths, private readonly userId?: string) {}

  /**
   * A record corrected into a starter category (FT-184): a phrase's words are counted, a payment's merchant is tied to
   * it. A lesson with nothing to teach changes nothing.
   */
  learnCategory(lesson: CategoryLesson): Promise<void> {
    if (!teachesAnything(lesson)) return Promise.resolve();
    return this.oneAtATime(async () => {
      try {
        const patterns = withLesson(await this.loadPatterns(true), lesson);
        const history = [...(await this.loadLearningData(true)), historyEntryOf(lesson, new Date().toISOString())]
          .slice(-HISTORY_LIMIT);
        await this.savePatterns(patterns);
        await this.saveLearningData(history);
        logger.info('Category lesson learned', {
          kind: lesson.kind, category: lesson.presetKey, userId: lesson.userId.substring(0, 8),
        });
      } catch (error) {
        logger.error('Failed to learn a category lesson', error as Error, { category: lesson.presetKey });
      }
    });
  }

  /** A record left the category it was corrected into (FT-184): every lesson it taught is taken back. */
  unlearnRecord(recordId: string): Promise<void> {
    return this.oneAtATime(async () => {
      try {
        const left = withoutLessonsOf(recordId, await this.loadPatterns(true), await this.loadLearningData(true));
        if (left.taken === 0) return;
        await this.savePatterns(left.patterns);
        await this.saveLearningData(left.history);
        logger.info('Category lessons taken back', { recordId, lessons: left.taken });
      } catch (error) {
        logger.error('Failed to take category lessons back', error as Error, { recordId });
      }
    });
  }

  /**
   * Get enhanced prompts based on learned patterns. Patterns name starter categories by key; they are
   * shown in the user's current names (`presetNames`), and a starter the user hid is left out.
   */
  async getEnhancedPrompts(basePrompt: string, presetNames?: Map<string, string>): Promise<string> {
    try {
      const patterns = await this.loadPatterns();
      
      // Words of corrections only once they give their category for sure (FT-184)
      const lessonWords = lessonWordsByCategory(patterns.words ?? [], true);
      if (!patterns.categories.length && !patterns.merchants.length && lessonWords.size === 0) {
        return basePrompt;
      }

      const categoryName = (key: string | undefined): string | undefined => {
        if (!key) return undefined;
        if (presetNames) return presetNames.get(key);
        return CATEGORY_PRESETS.find(preset => preset.key === key)?.name;
      };

      // A bare brand («yandex» of an old seed, FT-150) would tell the AI that «yandex plus» is transport too
      const shown = (words: string[]) => words.filter(word => !isBareBrand(word));

      let enhancement = '\n\nИЗУЧЕННЫЕ ПАТТЕРНЫ (используй для точной категоризации):\n';

      // Add learned category patterns
      if (patterns.categories.length > 0 || lessonWords.size > 0) {
        enhancement += '\nКАТЕГОРИИ:\n';
        patterns.categories
          .filter(p => p.usageCount >= MIN_PATTERN_USES)
          .sort((a, b) => b.confidence - a.confidence)
          .slice(0, 20) // Top 20 patterns
          .forEach(pattern => {
            const name = categoryName(pattern.category);
            const keywords = shown(pattern.keywords);
            if (name && keywords.length > 0) enhancement += `• "${keywords.join('", "')}" → ${name}\n`;
          });
        lessonWords.forEach((words, key) => {
          const name = categoryName(key);
          if (name) enhancement += `• "${words.join('", "')}" → ${name}\n`;
        });
      }

      // Add learned merchant patterns
      if (patterns.merchants.length > 0) {
        enhancement += '\nМЕРЧАНТЫ:\n';
        patterns.merchants
          // A payment's merchant is matched only whole (FT-184): the AI is not told to read it as a word
          .filter(p => p.usageCount >= MIN_PATTERN_USES && !p.fromPayments)
          .sort((a, b) => b.usageCount - a.usageCount)
          .slice(0, 15) // Top 15 merchants
          .forEach(pattern => {
            const aliases = shown(pattern.aliases);
            if (aliases.length === 0) return;
            enhancement += `• "${aliases.join('", "')}" → ${pattern.normalizedName}`;
            const name = categoryName(pattern.category);
            if (name) enhancement += ` (${name})`;
            enhancement += '\n';
          });
      }

      return basePrompt + enhancement;
    } catch (error) {
      logger.error('Failed to enhance prompts', error as Error);
      return basePrompt;
    }
  }

  /**
   * Learned words that name a starter category, by its key (FT-138): from the patterns the AI prompt shows,
   * the aliases of merchants with a category and those keywords of category patterns that point at it —
   * not «купил», «деньги» or a word two categories share (`namingWordsOf`); and the words corrections taught it at
   * least twice (FT-184, `MIN_WORD_LESSONS`).
   */
  async learnedCategoryWords(): Promise<Map<string, string[]>> {
    const patterns = await this.loadPatterns();
    const named = namingWordsOf({
      categories: patterns.categories
        .filter(pattern => pattern.usageCount >= MIN_PATTERN_USES)
        .map(pattern => ({ key: pattern.category, keywords: pattern.keywords })),
      merchants: patterns.merchants
        .filter(merchant => merchant.usageCount >= MIN_PATTERN_USES && merchant.category && !merchant.fromPayments)
        .map(merchant => ({ key: merchant.category!, aliases: merchant.aliases })),
    });
    for (const [key, words] of lessonWordsByCategory(patterns.words ?? [], true)) {
      named.set(key, [...new Set([...(named.get(key) ?? []), ...words])]);
    }
    return named;
  }

  /** Words one correction taught a starter category (FT-184): they give it as a guess, «Продукты?». */
  async tentativeCategoryWords(): Promise<Map<string, string[]>> {
    return lessonWordsByCategory((await this.loadPatterns()).words ?? [], false);
  }

  /** Merchants corrections tied to a starter category, by `merchantKey` (FT-184): a payment there needs no AI. */
  async learnedMerchants(): Promise<Map<string, string>> {
    return merchantCategories((await this.loadPatterns()).merchants);
  }

  private oneAtATime<T>(change: () => Promise<T>): Promise<T> {
    const next = this.changes.then(change, change);
    this.changes = next.catch(() => undefined);
    return next;
  }

  /**
   * The user deleted their data (#773): their own files go. A user the shared files of before #758 name would start from
   * them again, so they get the seed as their own files instead — a fresh start, as a newcomer's.
   */
  forget(): Promise<void> {
    return this.oneAtATime(async () => {
      if (!this.paths.learningData || !this.paths.patterns) return;
      await fs.rm(path.dirname(this.paths.learningData), { recursive: true, force: true });
      this.patternsRead = undefined;
      if (!(await this.startsFromLegacy())) return;
      const seedPatterns = await readLearningFile(this.paths.patternsSeed);
      const seedHistory = await readLearningFile(this.paths.learningDataSeed);
      await writeLearningFile(this.paths.patterns,
        seedPatterns !== undefined ? migratePatterns(seedPatterns as LearnedPatterns) : { categories: [], merchants: [] });
      await writeLearningFile(this.paths.learningData,
        seedHistory !== undefined ? migrateLearningData(seedHistory as LearningData[]) : []);
    });
  }

  /** `forChange`: the read is followed by a write, so a broken file is kept beside it first. */
  private async loadLearningData(forChange = false): Promise<LearningData[]> {
    const data = this.paths.learningData ? await readLearningFile(this.paths.learningData, forChange) : undefined;
    if (data !== undefined) return migrateLearningData(data as LearningData[]);
    if (await this.startsFromLegacy()) {
      // Only this user's entries and the seed's go into their own history
      const legacy = (await readLearningFile(this.paths.legacyLearningData)) as LearningData[] | undefined;
      if (Array.isArray(legacy)) {
        return migrateLearningData(legacy.filter(entry => entry.userId === this.userId || entry.userId === SEED_USER));
      }
    }
    const seed = await readLearningFile(this.paths.learningDataSeed);
    return seed !== undefined ? migrateLearningData(seed as LearningData[]) : [];
  }

  /** The shared history of before #758 names this user: its patterns are theirs to start from. */
  private startsFromLegacy(): Promise<boolean> {
    const userId = this.userId;
    if (!userId) return Promise.resolve(false);
    this.ownsLegacy ??= readLearningFile(this.paths.legacyLearningData).then(
      legacy => Array.isArray(legacy) && legacy.some(entry => (entry as LearningData)?.userId === userId)
    );
    return this.ownsLegacy;
  }

  private async saveLearningData(data: LearningData[]): Promise<void> {
    try {
      if (!this.paths.learningData) throw new Error('A store without a user writes nothing');
      await writeLearningFile(this.paths.learningData, data);
    } catch (error) {
      logger.error('Failed to save learning data', error as Error);
    }
  }

  /** A read for a change always goes to the disk; any other reuses the last read while the file is the same. */
  private async loadPatterns(forChange = false): Promise<LearnedPatterns> {
    if (forChange) return this.readPatterns(true);
    // Stamped before the read: a file replaced in between is newer than its stamp and read again next time
    const stamp = await this.patternsStamp();
    if (this.patternsRead?.stamp === stamp) return this.patternsRead.patterns;
    const patterns = await this.readPatterns(false);
    this.patternsRead = { stamp, patterns };
    return patterns;
  }

  private async readPatterns(forChange: boolean): Promise<LearnedPatterns> {
    const data = this.paths.patterns ? await readLearningFile(this.paths.patterns, forChange) : undefined;
    if (data !== undefined) return migratePatterns(data as LearnedPatterns);
    if (await this.startsFromLegacy()) {
      const legacy = await readLearningFile(this.paths.legacyPatterns);
      if (legacy !== undefined) return migratePatterns(legacy as LearnedPatterns);
    }
    const seed = await readLearningFile(this.paths.patternsSeed);
    return seed !== undefined ? migratePatterns(seed as LearnedPatterns) : { categories: [], merchants: [] };
  }

  /** Which file the patterns come from and its version: the runtime file, else the seed, else none. */
  private async patternsStamp(): Promise<string> {
    const legacy = (await this.startsFromLegacy()) ? [this.paths.legacyPatterns] : [];
    for (const file of [this.paths.patterns, ...legacy, this.paths.patternsSeed]) {
      if (!file) continue;
      try {
        const { ino, size, mtimeMs } = await fs.stat(file);
        return `${file}:${ino}:${size}:${mtimeMs}`;
      } catch {
        // No such file: the next one, as the read does
      }
    }
    return 'none';
  }

  private async savePatterns(patterns: LearnedPatterns): Promise<void> {
    try {
      if (!this.paths.patterns) throw new Error('A store without a user writes nothing');
      await writeLearningFile(this.paths.patterns, patterns);
    } catch (error) {
      logger.error('Failed to save patterns', error as Error);
    }
  }
}


/** The user of the seed's own history entries. */
const SEED_USER = 'system-seed';

/** A user id as a folder name: an id of letters, digits, `-` and `_` as it is, anything else hashed. */
function folderOf(userId: string): string {
  return /^[A-Za-z0-9_-]{1,64}$/.test(userId) ? userId : createHash('sha256').update(userId).digest('hex');
}

/**
 * What corrections taught, per user (#758). Each user's words and merchants teach only their own records and their own
 * AI prompt: one person's shops never reach another person's prompt, and nobody can steer another's categories. A read
 * without a user sees the seed only.
 */
export class TransactionLearningService implements CategoryLessons {
  private readonly dataDir: string;
  private readonly users = new Map<string, UserLearning>();
  private readonly seedOnly: UserLearning;

  constructor(rootDir: string = process.cwd()) {
    this.dataDir = path.join(rootDir, 'data');
    this.seedOnly = new UserLearning(this.sharedPaths());
  }

  private sharedPaths(): StorePaths {
    return {
      legacyLearningData: path.join(this.dataDir, 'learning-data.json'),
      legacyPatterns: path.join(this.dataDir, 'patterns.json'),
      learningDataSeed: path.join(this.dataDir, 'learning-data.seed.json'),
      patternsSeed: path.join(this.dataDir, 'patterns.seed.json'),
    };
  }

  /** The user's learning; the seed only without a user. */
  private of(userId: string | undefined): UserLearning {
    if (!userId) return this.seedOnly;
    let learning = this.users.get(userId);
    if (!learning) {
      const dir = path.join(this.dataDir, 'learning', folderOf(userId));
      learning = new UserLearning({
        ...this.sharedPaths(),
        learningData: path.join(dir, 'learning-data.json'),
        patterns: path.join(dir, 'patterns.json'),
      }, userId);
      this.users.set(userId, learning);
    }
    return learning;
  }

  /** A record corrected into a starter category (FT-184), learned for its owner only (#758). */
  learnCategory(lesson: CategoryLesson): Promise<void> {
    return this.of(lesson.userId).learnCategory(lesson);
  }

  /** Every lesson the record taught its owner is taken back (FT-184). */
  unlearnRecord(recordId: string, userId: string): Promise<void> {
    return this.of(userId).unlearnRecord(recordId);
  }

  /** The parser prompt with what this user's corrections taught. */
  getEnhancedPrompts(basePrompt: string, presetNames?: Map<string, string>, userId?: string): Promise<string> {
    return this.of(userId).getEnhancedPrompts(basePrompt, presetNames);
  }

  /** Learned words that name a starter category for this user (FT-138, FT-184). */
  learnedCategoryWords(userId?: string): Promise<Map<string, string[]>> {
    return this.of(userId).learnedCategoryWords();
  }

  /** Words one correction of this user taught a starter category (FT-184). */
  tentativeCategoryWords(userId?: string): Promise<Map<string, string[]>> {
    return this.of(userId).tentativeCategoryWords();
  }

  /** The user deleted their data (#773): what their corrections taught is forgotten. */
  forget(userId: string): Promise<void> {
    return this.of(userId).forget();
  }

  /** Merchants this user's corrections tied to a starter category (FT-184). */
  learnedMerchants(userId?: string): Promise<Map<string, string>> {
    return this.of(userId).learnedMerchants();
  }
}

/**
 * Patterns from before FT-099 name old static ids. They are mapped to starter keys when read and
 * written back that way on the next save; patterns that land on the same key are merged.
 */
export function migratePatterns(patterns: LearnedPatterns): LearnedPatterns {
  const byKey = new Map<string, CategoryPattern>();
  for (const pattern of patterns.categories ?? []) {
    const key = presetKeyForLearning(pattern.category);
    const merged = byKey.get(key);
    if (!merged) {
      byKey.set(key, { ...pattern, category: key, keywords: [...pattern.keywords] });
      continue;
    }
    for (const keyword of pattern.keywords) {
      if (!merged.keywords.includes(keyword)) merged.keywords.push(keyword);
    }
    merged.usageCount += pattern.usageCount;
    merged.confidence = Math.max(merged.confidence, pattern.confidence);
  }
  return {
    categories: [...byKey.values()],
    merchants: (patterns.merchants ?? []).map(merchant => ({
      ...merchant,
      category: merchant.category ? presetKeyForLearning(merchant.category) : merchant.category,
    })),
    words: patterns.words ?? [],
  };
}

/** Learning history from before FT-099: category values become starter keys. */
export function migrateLearningData(entries: LearningData[]): LearningData[] {
  return entries.map(entry => ({
    ...entry,
    originalParsing: { ...entry.originalParsing, category: presetKeyForLearning(entry.originalParsing.category) },
    userCorrection: entry.userCorrection.category
      ? { ...entry.userCorrection, category: presetKeyForLearning(entry.userCorrection.category) }
      : entry.userCorrection,
  }));
}

// Singleton instance
export const transactionLearning = new TransactionLearningService();