import { useState } from 'react';
import { cn } from '@/shared/lib/utils';

/**
 * A shown amount that answers its change (#835): after the first value, each new one slides into place in 250 ms, like
 * iOS's numeric content transition — the balance after a phrase, a month tile after a delete. The value as the screen
 * opened appears at once; under `prefers-reduced-motion` the global rule of globals.css stops the animation.
 */
export function ChangingValue({ value, className }: { value: string; className?: string }) {
  const [first] = useState(value);
  const [moved, setMoved] = useState(false);
  // Remembered from an earlier render, as React's docs do it: set during render, no effect and no second paint
  if (!moved && value !== first) setMoved(true);
  return (
    <span key={value} className={cn('inline-block', (moved || value !== first) && 'animate-value-in', className)}>
      {value}
    </span>
  );
}
