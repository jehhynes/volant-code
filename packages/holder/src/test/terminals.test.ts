import { describe, expect, it } from 'vitest';
import { pseudoTerminals } from '../terminals.js';
import { destroyTerminal, linuxTerminals } from '../terminals/linux.js';
import { macTerminals } from '../terminals/macos.js';
import { windowsTerminals } from '../terminals/windows.js';

/** A node-pty Windows terminal as far as the close reads it. */
function windowsPty(agent: Record<string, unknown>): { pty: unknown; calls: unknown[][] } {
  const calls: unknown[][] = [];

  return { pty: { _agent: { _useConpty: true, _useConptyDll: false, _pty: 3, _ptyNative: { kill: (...args: unknown[]) => calls.push(args) }, ...agent } }, calls };
}

describe('pseudoTerminals close', () => {
  it('closes a ConPTY pseudo-console through the native kill with its id, and reports it closed', () => {
    const { pty, calls } = windowsPty({});

    expect(pseudoTerminals('win32').close(pty)).toBe(true);
    expect(calls).toEqual([[3, false]]);
  });

  it('closes a node-pty 1.2 pseudo-console, whose agent has no _useConpty', () => {
    const { pty, calls } = windowsPty({ _useConpty: undefined });

    expect(pseudoTerminals('win32').close(pty)).toBe(true);
    expect(calls).toEqual([[3, false]]);
  });

  it.each([
    ['conpty.dll, whose native kill also terminates the program', { _useConptyDll: true }],
    ['winpty', { _useConpty: false }],
    ['no pseudo-console id', { _pty: undefined }],
    ['no native kill', { _ptyNative: {} }],
    ['a native kill that is not a function', { _ptyNative: { kill: 1 } }],
  ])('refuses %s on Windows without calling anything', (_name, agent) => {
    const { pty, calls } = windowsPty(agent);

    expect(pseudoTerminals('win32').close(pty)).toBe(false);
    expect(calls).toEqual([]);
  });

  it('refuses a Windows terminal without an agent, or none at all', () => {
    expect(pseudoTerminals('win32').close({ destroy: () => undefined })).toBe(false);
    expect(pseudoTerminals('win32').close(null)).toBe(false);
  });

  it('destroys a Unix terminal, which closes its master side, and reports it closed', () => {
    const calls: unknown[] = [];
    const pty = { destroy(this: unknown) { calls.push(this); } };

    expect(pseudoTerminals('linux').close(pty)).toBe(true);
    expect(calls).toEqual([pty]);
  });

  it("hangs up the program's whole process group on macOS, where node-pty signals the program alone, and leaves it to the terminal on Linux", () => {
    const hungUp: number[] = [];
    const pty = { pid: 4321, destroy: () => undefined };

    expect(pseudoTerminals('darwin', (pid) => hungUp.push(pid)).close(pty)).toBe(true);
    expect(pseudoTerminals('linux', (pid) => hungUp.push(pid)).close(pty)).toBe(true);
    expect(hungUp).toEqual([4321]);
    // A group that has already ended is no failure.
    expect(pseudoTerminals('darwin', () => {
      throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
    }).close(pty)).toBe(true);
  });

  it('refuses a Unix terminal without destroy, or none at all', () => {
    expect(pseudoTerminals('linux').close({ _agent: {} })).toBe(false);
    expect(pseudoTerminals('linux').close(undefined)).toBe(false);
  });
});

describe('pseudoTerminals release', () => {
  /** A node-pty Windows terminal as far as the release reads it, recording each call with its receiver. */
  function windowsAgent(agent: Record<string, unknown> = {}): { pty: unknown; calls: string[] } {
    const calls: string[] = [];
    const thread = {
      on(this: unknown, event: string, listener: () => void) {
        calls.push(this === thread ? `thread.on ${event}` : 'thread.on unbound');
        listener();
      },
    };
    const worker = { _worker: thread, dispose(this: unknown) { calls.push(this === worker ? 'worker.dispose' : 'worker.dispose unbound'); } };
    const input = { destroy(this: unknown) { calls.push(this === input ? 'input.destroy' : 'input.destroy unbound'); } };

    return { pty: { _agent: { _conoutSocketWorker: worker, _inSocket: input, ...agent } }, calls };
  }

  it("disposes node-pty's output Worker, ignoring its errors from then on, and destroys its input pipe on Windows", () => {
    const { pty, calls } = windowsAgent();

    expect(pseudoTerminals('win32').release(pty)).toEqual(['worker', 'input']);
    expect(calls).toEqual(['thread.on error', 'worker.dispose', 'input.destroy']);
  });

  it.each([
    ['no Worker', { _conoutSocketWorker: undefined }, ['input'], ['input.destroy']],
    ['a Worker without dispose', { _conoutSocketWorker: { dispose: 1 } }, ['input'], ['input.destroy']],
    ['a Worker without its thread', { _conoutSocketWorker: { dispose: () => undefined } }, ['worker', 'input'], ['input.destroy']],
    ['no input pipe', { _inSocket: null }, ['worker'], ['thread.on error', 'worker.dispose']],
    ['an input pipe without destroy', { _inSocket: {} }, ['worker'], ['thread.on error', 'worker.dispose']],
  ])('frees only what it finds when the agent has %s', (_name, agent, released, called) => {
    const { pty, calls } = windowsAgent(agent);

    expect(pseudoTerminals('win32').release(pty)).toEqual(released);
    expect(calls).toEqual(called);
  });

  it('frees nothing for a terminal without an agent, or none at all', () => {
    expect(pseudoTerminals('win32').release({})).toEqual([]);
    expect(pseudoTerminals('win32').release(null)).toEqual([]);
  });

  it('frees nothing on other platforms, where node-pty frees its own', () => {
    const { pty, calls } = windowsAgent();

    expect(pseudoTerminals('linux').release(pty)).toEqual([]);
    expect(calls).toEqual([]);
  });
});

describe('pseudoTerminals', () => {
  it("picks Windows' for win32, macOS's for darwin and Linux's elsewhere", () => {
    expect(pseudoTerminals('win32')).toBe(windowsTerminals);
    expect(pseudoTerminals('linux')).toBe(linuxTerminals);
    expect(pseudoTerminals('freebsd')).toBe(linuxTerminals);
    expect(pseudoTerminals('darwin')).not.toBe(linuxTerminals);
  });
});

describe('windowsTerminals', () => {
  it('closes a pseudo-console only after its first output', () => {
    expect(windowsTerminals.closeAfterOutput).toBe(true);
  });
});

describe('linuxTerminals', () => {
  it('closes at once and frees nothing', () => {
    expect(linuxTerminals.closeAfterOutput).toBe(false);
    expect(linuxTerminals.release({ destroy: () => undefined })).toEqual([]);
  });

  it('destroys a terminal, and reports false for one without destroy', () => {
    let destroyed = 0;
    const destroy = () => void destroyed++;

    expect(destroyTerminal({ destroy })).toBe(true);
    expect(destroyTerminal({ pid: 12 })).toBe(false);
    expect(destroyed).toBe(1);
  });

  it('never reads the pid, so a terminal whose pid fails once destroyed still closes', () => {
    const pty = {
      destroy: () => undefined,
      get pid(): number {
        throw new Error('destroyed');
      },
    };

    expect(linuxTerminals.close(pty)).toBe(true);
  });
});

describe('macTerminals', () => {
  it('closes at once, frees nothing, and hangs up no group for a terminal without a pid or a destroy', () => {
    const hungUp: number[] = [];
    const terminals = macTerminals((pid) => hungUp.push(pid));

    expect(terminals.closeAfterOutput).toBe(false);
    expect(terminals.release({ pid: 7, destroy: () => undefined })).toEqual([]);
    expect(terminals.close({ destroy: () => undefined })).toBe(true);
    expect(terminals.close({ pid: 7 })).toBe(false);
    expect(hungUp).toEqual([]);
  });

  it('hangs up the group after destroying the terminal, so the pid it reads is the one the terminal had', () => {
    const calls: string[] = [];
    const terminals = macTerminals((pid) => calls.push(`hang up ${pid}`));

    expect(terminals.close({ pid: 9, destroy: () => calls.push('destroy') })).toBe(true);
    expect(calls).toEqual(['destroy', 'hang up 9']);
  });
});
