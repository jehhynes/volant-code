import { describe, expect, it } from 'vitest';
import { askTailscale } from '../tailscaleQuestion.js';

/** Runs the question with the operator's `answers` and the setup's `outcomes` in turn. */
async function run({ why = null as string | null, answers = null as string[] | null, outcomes = [] as Array<{ address: string } | { error: string }> }) {
  const asked: string[] = [];
  let setups = 0;
  let said = '';

  await askTailscale({
    notReady: async () => why,
    ask: answers === null ? null : async (question) => {
      asked.push(question);
      return answers.shift()!;
    },
    setUp: async () => outcomes[setups++]!,
    write: (text) => (said += text),
  });

  return { asked, setups, said };
}

const LATER = 'press "Set up Tailscale" in Settings › Devices';

describe('askTailscale', () => {
  it('sets up on Enter, and asks again after a failure', async () => {
    const { asked, said } = await run({ answers: ['', 'y'], outcomes: [{ error: 'Approve it first.' }, { address: 'https://pc.example.ts.net' }] });

    expect(asked).toEqual(['Open Volant Code on your phone and other devices through Tailscale? [Y/n] ', 'Try again? [Y/n] ']);
    expect(said).toBe('Approve it first.\nYour devices reach Volant Code at https://pc.example.ts.net. Pair each device in Settings › Devices.\n');
  });

  it('changes nothing on no, and says where to do it later', async () => {
    const { setups, said } = await run({ answers: ['n'] });

    expect([setups, said]).toEqual([0, expect.stringContaining(LATER)]);
  });

  it('asks nothing without a terminal, or while Tailscale is not ready', async () => {
    expect(await run({})).toEqual({ asked: [], setups: 0, said: expect.stringContaining(LATER) });
    expect(await run({ why: 'the tailscale command was not found', answers: [] })).toEqual({ asked: [], setups: 0, said: expect.stringMatching(/not found[\s\S]*Set up Tailscale/) });
  });
});
