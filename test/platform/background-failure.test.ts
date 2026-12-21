// A failed background run must say why: before, it logged only the error's name ("error"
// for every database failure), which hid a refused login or a missing table.
import { describe, expect, it } from 'vitest';
import { failureFields } from '../../src/compose/background.ts';

function databaseError(code: string, message: string): Error {
  const error = new Error(message);
  error.name = 'error';
  Object.assign(error, { code, routine: 'auth_failed' });
  return error;
}

describe('a failed background run', () => {
  it('logs the database error code and routine, not a bare name', () => {
    const fields = failureFields(databaseError('28P01', 'password authentication failed for user "app"'));
    expect(fields['error']).toMatchObject({ code: '28P01', message: '28P01', routine: 'auth_failed' });
  });

  it('never logs the message, which may carry values', () => {
    const fields = failureFields(databaseError('23505', 'Key (phone)=(+97455512345) already exists'));
    expect(JSON.stringify(fields)).not.toContain('97455512345');
  });

  it('names a thrown non-error by its kind', () => {
    expect(failureFields('boom')['error']).toMatchObject({ type: 'string' });
  });
});
