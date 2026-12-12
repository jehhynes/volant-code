import { describe, expect, it } from 'vitest';
import { COMMANDS, parseInvocation, SERVE_FLAGS, USAGE } from '../cli.js';

describe('parseInvocation', () => {
  it('serves with no arguments and with every serving flag, with or without a value', () => {
    expect(parseInvocation([])).toEqual({ kind: 'serve' });
    expect(parseInvocation(SERVE_FLAGS.map((name) => `--${name}=1`))).toEqual({ kind: 'serve' });
    expect(parseInvocation(['--stop'])).toEqual({ kind: 'serve' });
    expect(parseInvocation(['--home=/h', '--config=/c', '--takeover=42', '--wait-ms=5', '--idle-ms=9', '--idle-release-ms=1', '--extension-port=0', '--page-port=0'])).toEqual({ kind: 'serve' });
  });

  it('names each command, with its arguments', () => {
    for (const command of COMMANDS) {
      expect(parseInvocation([command])).toEqual({ kind: 'command', command });
      expect(parseInvocation([command, '--home=/h', 'x', '--bogus'])).toEqual({ kind: 'command', command });
    }

    expect(parseInvocation(['report', 'stage', 's1', 'plan'])).toEqual({ kind: 'command', command: 'report' });
    expect(parseInvocation(['report', 'worktree', 's1'])).toEqual({ kind: 'command', command: 'report' });
    expect(parseInvocation(['report', 'link', 's1'])).toEqual({ kind: 'command', command: 'report' });
    expect(parseInvocation(['report', 'claim', 's1', 'u', '--release', 'k'])).toEqual({ kind: 'command', command: 'report' });
  });

  it('asks for help with help, --help or -h first, after a command, or anywhere while serving', () => {
    for (const argv of [['help'], ['--help'], ['-h'], ['help', '--bogus'], ['--stop', '-h'], ['--page-port=0', '--help'], ['report', '--help'], ['start', '-h']]) {
      expect(parseInvocation(argv)).toEqual({ kind: 'help' });
    }
  });

  it('keeps --help after a command argument as that command\'s own argument', () => {
    expect(parseInvocation(['report', 'stage', '--help'])).toEqual({ kind: 'command', command: 'report' });
  });

  it('reports the first unknown flag or word, so it never serves', () => {
    expect(parseInvocation(['--bogus'])).toEqual({ kind: 'unknown', option: '--bogus' });
    expect(parseInvocation(['--stop', '--nope=1', '--other'])).toEqual({ kind: 'unknown', option: '--nope=1' });
    expect(parseInvocation(['attach', 's1'])).toEqual({ kind: 'unknown', option: 'attach' });
    expect(parseInvocation(['--stopped'])).toEqual({ kind: 'unknown', option: '--stopped' });
    expect(parseInvocation(['-x'])).toEqual({ kind: 'unknown', option: '-x' });
    expect(parseInvocation(['--bogus', '--help'])).toEqual({ kind: 'unknown', option: '--bogus' });
    expect(parseInvocation(['attach', '-h'])).toEqual({ kind: 'unknown', option: 'attach' });
    expect(parseInvocation(['--help=1'])).toEqual({ kind: 'unknown', option: '--help=1' });
  });

  it('documents every command and serving flag in the usage', () => {
    for (const command of COMMANDS) {
      expect(USAGE).toContain(command);
    }

    for (const name of SERVE_FLAGS) {
      expect(USAGE).toContain(`--${name}`);
    }
  });
});
