import { createInterface } from 'node:readline/promises';

export interface TailscaleQuestion {
  /** Why Tailscale is not ready on this computer; null when it is. */
  notReady(): Promise<string | null>;
  /** Asks the operator; null without a terminal to ask in. */
  ask: ((question: string) => Promise<string>) | null;
  /** Serves the page and lets the devices in: its address, or why not. */
  setUp(): Promise<{ address: string } | { error: string }>;
  write(text: string): void;
}

const LATER = 'To open Volant Code on your phone and other devices, press "Set up Tailscale" in Settings › Devices.\n';

const yes = (answer: string): boolean => /^(y(es)?)?$/i.test(answer.trim());

/**
 * Offers to open the page to the operator's other devices, again after each failure they choose to retry. It asks first, since serving the page
 * changes the operator's Tailscale configuration (operator decision 2026-12-26).
 */
export async function askTailscale({ notReady, ask, setUp, write }: TailscaleQuestion): Promise<void> {
  const why = await notReady();

  if (why !== null) {
    write(`Volant Code opens on this computer only: ${why}.\n${LATER}`);
    return;
  }

  if (ask === null) {
    write(`Volant Code opens on this computer only.\n${LATER}`);
    return;
  }

  let question = 'Open Volant Code on your phone and other devices through Tailscale? [Y/n] ';

  while (yes(await ask(question))) {
    const done = await setUp();

    if ('address' in done) {
      write(`Your devices reach Volant Code at ${done.address}. Pair each device in Settings › Devices.\n`);
      return;
    }

    write(`${done.error}\n`);
    question = 'Try again? [Y/n] ';
  }

  write(LATER);
}

/** Asks in the terminal; Ctrl+C and Ctrl+D answer no. Null when there is no terminal. */
export function terminalAsk(): ((question: string) => Promise<string>) | null {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return null;

  return async (question) => {
    const lines = createInterface({ input: process.stdin, output: process.stdout });
    const closed = new Promise<string>((resolve) => lines.once('close', () => {
      process.stdout.write('\n');
      resolve('n');
    }));

    try {
      return await Promise.race([lines.question(question), closed]);
    } finally {
      lines.removeAllListeners('close');
      lines.close();
    }
  };
}
