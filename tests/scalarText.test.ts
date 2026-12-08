import { scalarText } from '../src/shared/domain/text/scalarText';

describe('scalarText (#854)', () => {
  it('keeps a string and writes a number or a boolean out', () => {
    expect(scalarText('Кафе')).toBe('Кафе');
    expect(scalarText(25000)).toBe('25000');
    expect(scalarText(true)).toBe('true');
  });

  it('gives an empty text for an object, an array or nothing, never «[object Object]»', () => {
    expect(scalarText({ name: 'x' })).toBe('');
    expect(scalarText(['x'])).toBe('');
    expect(scalarText(null)).toBe('');
    expect(scalarText(undefined)).toBe('');
  });
});
