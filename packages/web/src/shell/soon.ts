// The page's only way to run something once the current task's code has run (a microtask), with a bound on chains of them. A microtask that
// queues another, and so on, never lets the page take an event, a timer or an answer, so a chain that does not end hangs the page until the
// browser kills it, as the worktrees list's look at the worktree shown once did. Each microtask queued here knows how many queued it, one
// from another; a chain past RUNAWAY_LIMIT is a loop, reported (and, in tests, thrown) and dropped, so the page goes on.

/** How long a chain of microtasks, each queued by the one before, may grow before it counts as a loop. */
export const RUNAWAY_LIMIT = 1_000;

/** The loops found since a test's start, which fail the test (src/test/setup.ts). */
export const runaways: string[] = [];

/** Says a loop was found and stopped, in the console, and keeps it for a test to fail on. */
export function reportRunaway(what: string): void {
  runaways.push(what);
  console.error(`Volant Code: ${what} looped and was stopped.`);
}

/** How long the chain is of the microtask running now; 0 outside one. */
let depth = 0;

/** Runs `run` in a microtask, once the current task's code has run. */
export function soon(run: () => void, what = 'A microtask chain'): void { // not UI text: names what looped in the console
  const next = depth + 1;

  if (next > RUNAWAY_LIMIT) {
    reportRunaway(what);
    return;
  }

  queueMicrotask(() => {
    const before = depth;

    depth = next;

    try {
      run();
    } finally {
      depth = before;
    }
  });
}
