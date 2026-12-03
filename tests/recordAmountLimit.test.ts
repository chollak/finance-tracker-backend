import { MAX_RECORD_AMOUNT_MINOR } from '../src/shared/application/validation/validators';
// The webapp's copy: what the Mini App refuses without a connection and names after one (#422)
import { MAX_RECORD_AMOUNT_MINOR as WEBAPP_MAX_RECORD_AMOUNT_MINOR } from '../webapp/src/shared/lib/money/limits';

/**
 * #422: one limit of a record's amount. Without a connection the Mini App refuses a larger amount at once; if the two
 * differed, it would accept a record the server refuses later, or refuse one the server takes.
 */
describe('the largest amount of a record (#422)', () => {
  it('is the same in the webapp and on the server', () => {
    expect(WEBAPP_MAX_RECORD_AMOUNT_MINOR).toBe(MAX_RECORD_AMOUNT_MINOR);
  });
});
