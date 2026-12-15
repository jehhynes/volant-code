import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readScreen } from '../screen.js';

/** A screen recorded from a held `agy` 1.5.31 at 120 by 40, scrubbed. */
const screen = (name: string) => readScreen(readFileSync(join(import.meta.dirname, '..', '..', 'test', 'fixtures', `screen-${name}.txt`), 'utf8').split('\n'));

describe('readScreen', () => {
  it('reads an idle input box showing its placeholder as ready, with no draft', () => {
    expect(screen('idle')).toEqual({ waits: null, turn: false, ready: true, box: true, draft: '', interrupted: false });
  });

  it('reads the operator’s text in the box as a draft', () => {
    expect(screen('draft')).toMatchObject({ ready: false, turn: false, draft: 'hello draft' });
  });

  it('reads a running turn, a command’s permission prompt and a question menu', () => {
    expect(screen('running')).toMatchObject({ turn: true, ready: false, waits: null, draft: '' });
    expect(screen('permission')).toMatchObject({ turn: true, waits: 'permission' });
    expect(screen('question')).toMatchObject({ turn: true, waits: 'question' });
  });

  it('reads the interrupt note above an empty box, and not after a second Esc’s hint alone or a resume’s notice', () => {
    expect(screen('interrupted')).toMatchObject({ interrupted: true, ready: true, turn: false });
    expect(screen('escAgain')).toMatchObject({ interrupted: false, waits: null });
    expect(screen('resumeNotice')).toMatchObject({ waits: null, ready: true, box: true });
    expect(screen('subagentIdle')).toMatchObject({ waits: null, ready: true, turn: false });
  });

  it('reads a subagent’s approval panel as a wait (AG26), and the interrupt note cut short by a narrow Console', () => {
    const panel = ['  self needs approval for Bash', '  ● Bash(echo hi)', '  ctrl+k approve · alt+j manage', '─'.repeat(40), '>', '─'.repeat(40), 'esc to cancel'];

    expect(readScreen(panel).waits).toBe('subagent');
    expect(readScreen(['> Reply with the single word: cherry', '  └ Interrupted · What should Antigravity CLI', '─'.repeat(40), '>', '─'.repeat(40), '? for shortcuts']).interrupted).toBe(true);
    expect(readScreen([]).box).toBe(false);
  });
});
