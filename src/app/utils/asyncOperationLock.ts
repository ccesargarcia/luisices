/** Acquires a synchronous lock before an async operation begins; returns its release function. */
export function acquireAsyncOperationLock(lock: { current: boolean }): (() => void) | null {
  if (lock.current) return null;
  lock.current = true;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    lock.current = false;
  };
}
