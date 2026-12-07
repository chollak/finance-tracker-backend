import type { Ref } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { cn } from '@/shared/lib/utils';
import { ROUTES } from '@/shared/lib/constants/routes';
import type { OpenedFromState } from '@/shared/lib/navigation';
import { pastelBgClass } from '@/shared/lib/pastel/categoryColors';
import { Button } from '@/shared/ui/pastel';
import type { QuickChip } from '../model/quickChips';
import { MAX_CAPTURE_TEXT_LENGTH } from '../model/validateCaptureText';

export interface ComposerViewProps {
  chips: QuickChip[];
  text: string;
  /** The phrase is being read: the round button waits, the field keeps the text. */
  sending: boolean;
  /** The text field, for the composer to give it the focus back after a send that timed out (FT-146). */
  inputRef?: Ref<HTMLInputElement>;
  onText: (text: string) => void;
  onSend: () => void;
  onChip: (chip: QuickChip) => void;
  /** The round button of an empty field: there is nothing to send yet, so it puts the cursor in the field (#314). */
  onFocusField: () => void;
  onCamera: () => void;
  /** No connection (FT-129, board «Главная без связи»): the send arrow writes on the device. */
  offline?: boolean;
}

/** The id of the field: the examples of the empty Home put a phrase there and the focus with it (#816). */
export const COMPOSER_FIELD_ID = 'composer-text';

const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';

function CameraIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M4 8.5A2.5 2.5 0 0 1 6.5 6h1.6l1.4-2h5l1.4 2h1.6A2.5 2.5 0 0 1 20 8.5v8a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 16.5v-8Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="12.5" r="3.4" fill="none" stroke="currentColor" strokeWidth="1.9" />
    </svg>
  );
}

function KeypadIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true" fill="currentColor">
      {[5, 10, 15].flatMap((cy) => [5, 10, 15].map((cx) => <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r="1.6" />))}
    </svg>
  );
}

function SendIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 20 20" aria-hidden="true">
      <path d="M10 16V4M5 9l5-5 5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * The phrase is being read (FT-146): the «…» of the row «Распознаю» on the board «Голосовой ввод», its dots pulsing one
 * after another with the login's waiting pulse; still under prefers-reduced-motion, where the words beside say it.
 */
function ReadingIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 20 20" aria-hidden="true" fill="currentColor">
      {[4, 10, 16].map((cx, index) => (
        <circle key={cx} cx={cx} cy="10" r="2" className="motion-safe:animate-waiting-pulse" style={{ animationDelay: `${index * 0.2}s` }} />
      ))}
    </svg>
  );
}

/** Words while the phrase is read: a live region from the start, silent until then, so the change is announced. */
const READING = 'Распознаю…';

/** The empty field's round button: what is missing before anything can be sent (Button.md). */
const EMPTY_ROUND = 'Напишите, что записать';

/**
 * The composer at the bottom of Home as the board «Главная» and Composer.md draw it (FT-114), from given
 * chips and text; `Composer` reads them and acts. On the screen's background, fixed to the bottom: the quick
 * chips in one row that scrolls sideways (44px pills in their category's pastel, the name 14px/700 and the
 * amount 500), then the 56px field on `card` with the camera and «Ввести вручную» inside, and the round 56px button
 * with the send arrow: `primary` once there is text, `track` while the field is empty (#314).
 *
 * The boards draw a microphone on the empty field, but voice is in the bot and the iOS app, not in the Mini App
 * (FT-117 dropped): a microphone here could only say «not here». The grey arrow is Pastel's «what is missing»
 * (Button.md) — its label says so, and a tap puts the cursor in the field, the one way to write a phrase here.
 */
export function ComposerView({
  chips,
  text,
  sending,
  inputRef,
  onText,
  onSend,
  onChip,
  onFocusField,
  onCamera,
  offline = false,
}: ComposerViewProps) {
  const { pathname } = useLocation();
  const openedFrom: OpenedFromState = { from: pathname };
  const hasText = text.trim().length > 0;

  return (
    <div
      role="region"
      aria-label="Быстрый ввод"
      className="fixed inset-x-0 bottom-0 z-40 mx-auto flex w-full max-w-3xl flex-col gap-2.5 bg-bg pb-[calc(1.5rem+env(safe-area-inset-bottom))] pt-3"
    >
      {chips.length > 0 && (
        <div role="group" aria-label="Частые операции" className="scrollbar-none flex gap-2 overflow-x-auto px-4">
          {chips.map((chip) => (
            <button
              key={chip.key}
              type="button"
              onClick={() => onChip(chip)}
              aria-label={chip.aria}
              className={cn(
                'flex h-touch shrink-0 items-center gap-1.5 whitespace-nowrap rounded-pill px-4 text-[14px] font-bold text-pastel-ink',
                'transition-transform duration-150 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-2 focus-visible:ring-offset-bg',
                pastelBgClass[chip.color]
              )}
            >
              <span>{chip.name}</span>
              <span className="font-medium tabular-nums opacity-75">{chip.amount}</span>
            </button>
          ))}
        </div>
      )}

      <form
        className="flex gap-2 px-4"
        aria-busy={sending}
        onSubmit={(event) => {
          event.preventDefault();
          if (hasText) onSend();
        }}
      >
        <div className="flex h-button min-w-0 flex-1 items-center gap-1 rounded-pill bg-card pl-5 pr-1.5 focus-within:ring-2 focus-within:ring-ink">
          <label className="flex h-full min-w-0 flex-1 items-center">
            <span className="sr-only">Новая запись текстом</span>
            {/* A long phrase ends with «…» rather than mid-letter where the field ends (FT-146) */}
            <input
              id={COMPOSER_FIELD_ID}
              ref={inputRef}
              type="text"
              value={text}
              onChange={(event) => onText(event.target.value)}
              placeholder="Кофе 25к, такси 18к…"
              maxLength={MAX_CAPTURE_TEXT_LENGTH}
              enterKeyHint="send"
              readOnly={sending}
              className="h-touch min-w-0 flex-1 truncate bg-transparent text-[15px] font-medium text-ink outline-none placeholder:text-ink-muted"
            />
          </label>
          <span
            role="status"
            aria-live="polite"
            className={sending ? 'shrink-0 whitespace-nowrap pl-2 pr-3.5 type-label text-ink-muted' : 'sr-only'}
          >
            {sending ? READING : ''}
          </span>
          {!sending && (
            <>
              <button
                type="button"
                onClick={onCamera}
                aria-label="Фото чека"
                className={cn('flex size-touch shrink-0 items-center justify-center rounded-pill text-ink', FOCUS)}
              >
                <CameraIcon />
              </button>
              <Link
                to={ROUTES.MANUAL_ENTRY}
                state={openedFrom}
                aria-label="Ввести вручную"
                className={cn('flex size-touch shrink-0 items-center justify-center rounded-pill text-ink', FOCUS)}
              >
                <KeypadIcon />
              </Link>
            </>
          )}
        </div>

        {hasText ? (
          <Button
            type="submit"
            variant="round"
            aria-label={sending ? READING : offline ? 'Записать без связи' : 'Распознать текст'}
            disabled={sending}
            aria-busy={sending}
            // Busy, not missing something (Button.md: grey is «what is missing»): it stays the main button
            className={sending ? 'disabled:cursor-progress disabled:bg-primary disabled:text-on-primary' : undefined}
          >
            {sending ? <ReadingIcon /> : <SendIcon />}
          </Button>
        ) : (
          <Button variant="round" aria-label={EMPTY_ROUND} onClick={onFocusField} className="bg-track text-ink">
            <SendIcon />
          </Button>
        )}
      </form>
    </div>
  );
}
