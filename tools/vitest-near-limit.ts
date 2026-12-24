import type { Reporter, TestCase } from 'vitest/node';

/**
 * Names each passed test that took over half its limit, hooks included, so a slowing test shows before a busy machine makes it fail at random
 * (docs/testing.md). It fails nothing, since a stricter limit would only fail sooner.
 */
export default class NearLimit implements Reporter {
  readonly #near: string[] = [];

  onTestCaseResult(test: TestCase): void {
    const took = test.diagnostic()?.duration ?? 0;
    const limit = test.options.timeout ?? test.project.config.testTimeout;

    if (test.result().state === 'passed' && took > limit / 2) this.#near.push(`${Math.round(took)} of ${limit} ms: ${test.module.relativeModuleId} > ${test.fullName}`);
  }

  onTestRunEnd(): void {
    // Emptied for the next run in watch mode.
    const near = this.#near.splice(0);

    if (near.length > 0) console.log(`\nTests that took over half their limit:\n${near.join('\n')}`);
  }
}
