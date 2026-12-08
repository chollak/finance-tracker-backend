import fs from 'fs';
import path from 'path';
import { checkAgainstSchema } from './helpers/apiContract';

/**
 * #785: the shared examples of answers, `tests/fixtures/api/examples.json`. Each one is what the schema allows for its
 * name — so an iOS Codable that decodes them all (ios/KapelkaTests/ApiExamplesTests.swift) reads what the server sends.
 */
const examples = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'api', 'examples.json'), 'utf8')) as Record<
  string,
  unknown
>;
const cases = Object.entries(examples)
  .filter(([name]) => !name.startsWith('$'))
  .flatMap(([name, list]) => (list as unknown[]).map((example, index) => [name, index, example] as const));

describe('the shared examples of answers (#785)', () => {
  it('has the answers iOS decodes', () => {
    const ios = ['QuickCaptureResult', 'SyncAnswer', 'AccountMove', 'ParsedStatement', 'StatementReview', 'StatementCommit'];
    expect(Object.keys(examples)).toEqual(expect.arrayContaining([...ios, 'AskAnswer', 'SavingsGoal', 'MerchantRule']));
  });

  it.each(cases)('%s #%i is what the schema allows', (name, _index, example) => {
    expect(() => checkAgainstSchema(name, example)).not.toThrow();
  });
});
