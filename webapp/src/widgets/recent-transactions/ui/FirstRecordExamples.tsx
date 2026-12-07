import { cn } from '@/shared/lib/utils';
import { CategoryDot } from '@/shared/ui/pastel';
import { FIRST_RECORD_EXAMPLES } from '../lib/firstRecordExamples';

const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';

export interface FirstRecordExamplesProps {
  /** A tap on an example: its phrase into the field (the record is written only when the person sends it). */
  onPick: (phrase: string) => void;
}

/** «Попробуйте»: the examples as rows of the records list, each a button that fills the composer. */
export function FirstRecordExamples({ onPick }: FirstRecordExamplesProps) {
  return (
    <div className="flex flex-col gap-2">
      <p className="px-1 text-[14px] font-medium leading-[1.45] text-ink-muted">
        Записей пока нет. Напишите в поле внизу, как другу, — Kapelka сама найдёт сумму, категорию и дату. Попробуйте:
      </p>
      <ul className="rounded-card bg-card px-2 py-1">
        {FIRST_RECORD_EXAMPLES.map((example) => (
          <li key={example.phrase}>
            <button
              type="button"
              onClick={() => onPick(example.phrase)}
              aria-label={`Вписать «${example.phrase}» в поле`}
              className={cn(
                'flex min-h-row w-full items-center rounded-control text-left text-ink transition-colors duration-150 active:bg-track',
                FOCUS
              )}
            >
              <span aria-hidden="true" className="flex h-row w-[52px] shrink-0 items-center justify-center pl-1">
                <CategoryDot name={example.category} color={example.color} />
              </span>
              <span className="flex min-w-0 flex-1 flex-col pr-2">
                <span className="truncate text-[15px] font-bold">{example.phrase}</span>
                <span className="truncate text-[13px] font-medium text-ink-muted">{example.result}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
