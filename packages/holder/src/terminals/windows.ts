import type { PseudoTerminals } from './terminal.js';

type Agent = {
  _useConpty?: unknown;
  _useConptyDll?: unknown;
  _pty?: unknown;
  _ptyNative?: { kill?: unknown };
  _conoutSocketWorker?: { dispose?: unknown; _worker?: { on?: unknown } };
  _inSocket?: { destroy?: unknown };
};

const agentOf = (pty: unknown): Agent | undefined => (pty as { _agent?: Agent } | null)?._agent;

/**
 * Windows' pseudo-consoles, through node-pty's private agent, checked here because a node-pty upgrade can change it (package.json pins the
 * version).
 */
export const windowsTerminals: PseudoTerminals = {
  close(pty) {
    const agent = agentOf(pty);

    // With conpty.dll the native kill also terminates the program. node-pty 1.2 has only ConPTY and no `_useConpty`; an agent that names
    // winpty (`_useConpty` false) has a kill that takes other arguments and kills the program.
    if (agent?._useConpty === false || agent?._useConptyDll !== false || typeof agent._pty !== 'number' || typeof agent._ptyNative?.kill !== 'function') {
      return false;
    }

    // ClosePseudoConsole; the output pipe stays read, so the program's last output reaches the screen.
    (agent._ptyNative.kill as (id: number, useConptyDll: boolean) => void)(agent._pty, false);

    return true;
  },

  closeAfterOutput: true,

  /**
   * node-pty 1.1.0 ends its output-pipe Worker thread only in `kill`, which the holder never calls, and never closes the input pipe, so without
   * this each ended session keeps a thread, a pipe handle and, through the Worker's listeners, its pseudo-terminal and screen.
   */
  release(pty) {
    const agent = agentOf(pty);
    const released: Array<'worker' | 'input'> = [];
    const worker = agent?._conoutSocketWorker;
    const input = agent?._inSocket;

    if (typeof worker?.dispose === 'function') {
      // The Worker fails when output reaches it after node-pty closed its end, and node-pty does not listen for that; it is ending anyway.
      if (typeof worker._worker?.on === 'function') {
        (worker._worker.on as (event: string, listener: () => void) => void).call(worker._worker, 'error', () => undefined);
      }

      // Terminates the Worker once node-pty's one-second drain timer passes.
      (worker.dispose as () => void).call(worker);
      released.push('worker');
    }

    if (typeof input?.destroy === 'function') {
      (input.destroy as () => void).call(input);
      released.push('input');
    }

    return released;
  },
};
