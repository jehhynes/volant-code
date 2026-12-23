// Which connected computer's Volant Code reaches the speech server: the page's own where a speech server answers at its address, else another where one
// does. Computers that share settings.json share the address too, which as ws://127.0.0.1 is right on one of them alone.
import type { PluginHost } from '../../../packages/web/src/plugins/pluginPages.js';
import type { Answer, Step } from './protocol.js';

/** Whether the speech server is to be found elsewhere, if anywhere. */
const elsewhere = (answer: Answer): boolean => 'why' in answer && answer.why !== 'lost';
const down = (answer: Answer): boolean => 'why' in answer && answer.why === 'down';

/** One dictation's calls, all to the computer that took its first step. */
export function placeOf(host: Pick<PluginHost, 'call' | 'environments' | 'state'>) {
  /** Undefined for the page's own. */
  let address: string | undefined;

  return {
    async step(step: Step): Promise<Answer> {
      const answer = (await host.call('step', step, address)) as Answer;

      if (address !== undefined || !elsewhere(answer)) return answer;

      let failed: { error: unknown } | null = null;
      /** What to say with none found: a server that does not answer, rather than an address missing. */
      let said = answer;
      const others = host.environments().filter((one) => !one.own && host.state(one.address) === 'on');
      const found = await Promise.any(
        others.map(async (one) => {
          const heard = await (host.call('step', step, one.address) as Promise<Answer>).catch((error: unknown) => {
            failed = { error };
            throw error;
          });

          if (elsewhere(heard)) {
            if (!down(said)) said = heard;
            throw new Error('none here');
          }

          return { address: one.address, heard };
        }),
      ).catch(() => null);

      if (found !== null) {
        address = found.address;
        return found.heard;
      }

      // One that did not answer may be the one that has it, so the step is tried again.
      if (failed !== null) throw (failed as { error: unknown }).error;
      return said;
    },
    cancel: (run: string, why?: string): void => void host.call('cancel', { run, ...(why === undefined ? {} : { why }) }, address).catch(() => undefined),
  };
}
