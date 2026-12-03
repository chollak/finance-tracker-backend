import { NotFoundError } from '../src/shared/domain/errors/AppError';
import { handleControllerError } from '../src/shared/infrastructure/utils/controllerHelpers';

/**
 * #359: a 404 says what is not found in `context.resource`, a key for a program, so a client does not read the start of
 * an English message. The code and the message stay as they were: iOS builds before #359 read the message.
 */
describe('NotFoundError: the resource (#359)', () => {
  it.each([
    ['Transaction', 'transaction'],
    ['Category', 'category'],
    ['Account', 'account'],
    ['Move', 'move'],
    ['Audit', 'audit'],
    ['Audit candidate', 'audit_candidate'],
    ['Goal', 'goal'],
    ['User', 'user'],
  ] as const)('%s → context.resource «%s», the message as before', (resource, key) => {
    const error = new NotFoundError(resource, 'id-1');

    expect(error.code).toBe('NOT_FOUND');
    expect(error.statusCode).toBe(404);
    expect(error.message).toBe(`${resource} not found: id-1`);
    expect(error.context).toEqual({ resource: key });
  });

  it('keeps the id out of the context: it is in the message only, as before', () => {
    expect(new NotFoundError('Category').context).toEqual({ resource: 'category' });
    expect(new NotFoundError('Category').message).toBe('Category not found');
  });

  it('the nested answer of a handler carries it next to the code and the message', () => {
    const res: any = {};
    res.status = jest.fn().mockReturnValue(res);
    res.json = jest.fn().mockReturnValue(res);

    handleControllerError(new NotFoundError('Transaction', 'record-1'), res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: {
        code: 'NOT_FOUND',
        message: 'Transaction not found: record-1',
        timestamp: expect.any(String),
        context: { resource: 'transaction' },
      },
    });
  });
});
