import { TestRunner, vi } from 'vitest';

/**
 * `vi.waitFor`'s options for a wait whose time is the machine's, such as a worker thread's build or a spawned process: the running test's own
 * timeout as the limit, so machine load lengthens the wait and only the test's timeout ends it (docs/testing.md).
 */
export const withinTest = (): { timeout: number } => ({ timeout: TestRunner.getCurrentTest()?.timeout ?? 5_000 });

// A setup file of every Vitest config: a `vi.waitFor` given no timeout waits within the test (withinTest), not Vitest's 1 s, which a session
// start through real I/O outlasted on a busy machine. A wait given its own timeout keeps it.
const waitFor = vi.waitFor;

vi.waitFor = ((callback, options) => waitFor(callback, typeof options === 'number' ? options : { ...withinTest(), ...options })) as typeof vi.waitFor;
