import { describe, expect, it } from 'vitest';
import { acquireAsyncOperationLock } from '../../src/app/utils/asyncOperationLock';

describe('acquireAsyncOperationLock', () => {
  it('rejects a second overlapping upload and releases once the first operation finishes', () => {
    const lock = { current: false };
    const releaseFirst = acquireAsyncOperationLock(lock);

    expect(releaseFirst).toBeTypeOf('function');
    expect(lock.current).toBe(true);
    expect(acquireAsyncOperationLock(lock)).toBeNull();

    releaseFirst?.();
    releaseFirst?.();
    expect(lock.current).toBe(false);
    expect(acquireAsyncOperationLock(lock)).toBeTypeOf('function');
  });
});
