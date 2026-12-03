import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BalanceCardSamples } from './BalanceCardSamples';

describe('BalanceCardSamples', () => {
  it('keeps the place of every card while Home’s code loads, so the blocks below do not jump (#612)', () => {
    const html = renderToStaticMarkup(<BalanceCardSamples long={false} />);

    expect(html).toContain('data-testid="balance-card-placeholders"');
    expect(html.match(/h-\[210px\]/g)).toHaveLength(11);
  });

  it('narrows the placeholders as «+30%» narrows the cards, except the wide ones', () => {
    const html = renderToStaticMarkup(<BalanceCardSamples long />);

    expect(html.match(/w-\[285px\]/g)).toHaveLength(6);
    expect(html.match(/w-\[358px\]/g)).toHaveLength(5);
  });
});
