import { getLogger, LogCategory } from '../../../shared/application/logging';
import { AnalysisContext, starterRecordCategories, UserCategorySource } from '../domain/categoryPrompt';
import { CategoryOfRecord, LearnedCategoryWords } from '../domain/categoryGuess';

/**
 * What the capture paths — a phrase, a voice, a payment — read of the user's categories and of the learned words
 * before they write (#438). A source that cannot be read never stops a capture: it goes on with the starter set or
 * without learned words.
 */

const logger = getLogger(LogCategory.OPENAI);

/** The user's categories for the parser prompt; the starter set if they cannot be read. */
export async function analysisContextFor(source: UserCategorySource | undefined, userId: string): Promise<AnalysisContext> {
  // Whose learned patterns the prompt shows goes with it even when the categories cannot be read (#758)
  if (!source) return { userId };
  try {
    const [categories, presetNames] = await Promise.all([source.promptCategories(userId), source.presetNames(userId)]);
    return { categories, presetNames, userId };
  } catch (error) {
    logger.error('Failed to read categories for the parser prompt', error as Error);
    return { userId };
  }
}

/** The user's visible categories for the word rule of the fast path (FT-143); the starter set if they cannot be read. */
export async function recordCategoriesFor(source: UserCategorySource | undefined, userId: string): Promise<CategoryOfRecord[]> {
  if (!source) return starterRecordCategories();
  try {
    return await source.recordCategories(userId);
  } catch (error) {
    logger.error('Failed to read categories for the text fast path', error as Error);
    return starterRecordCategories();
  }
}

/** Words one correction taught (FT-184): they give their category on the fast path, as a guess. */
export async function tentativeWordsFor(
  source: LearnedCategoryWords | undefined,
  userId: string
): Promise<ReadonlyMap<string, readonly string[]>> {
  if (!source?.tentativeCategoryWords) return new Map();
  try {
    return await source.tentativeCategoryWords(userId);
  } catch (error) {
    logger.error('Failed to read tentative category words', error as Error);
    return new Map();
  }
}

/**
 * Learned words of the starter categories, for the category guess rule (FT-138). Without them every
 * category the words do not name stays a guess — the capture goes on.
 */
export async function learnedWordsFor(
  source: LearnedCategoryWords | undefined,
  userId: string
): Promise<ReadonlyMap<string, readonly string[]>> {
  if (!source) return new Map();
  try {
    return await source.learnedCategoryWords(userId);
  } catch (error) {
    logger.error('Failed to read learned category words', error as Error);
    return new Map();
  }
}
