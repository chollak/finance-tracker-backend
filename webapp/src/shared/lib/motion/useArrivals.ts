import { useEffect, useRef } from 'react';

/**
 * Which of `ids` arrived after the list was first shown (#835): a record just written slides into «Последние
 * операции», while the list as it opened appears at once. An id is new once — the next render keeps its class, and a
 * CSS animation plays only when the element mounts.
 */
export function useArrivals(ids: readonly (string | null | undefined)[]): (id: string | null | undefined) => boolean {
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    const known = seen.current ?? new Set<string>();
    for (const id of ids) if (id) known.add(id);
    seen.current = known;
  });
  return (id) => Boolean(id && seen.current && !seen.current.has(id));
}
