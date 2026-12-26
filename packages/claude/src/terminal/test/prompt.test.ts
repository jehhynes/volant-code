import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { showsStartPrompt } from '../../sessions/codeMode.js';
import { EMPTY_DENY, dialogSteps, promptInput, promptKeyData, readDialog, readPermissionDialog, readPrompt, samePrompt, screenRows } from '../prompt.js';

// Screens recorded from Claude Code 2.1.330 in the classic renderer, paths scrubbed.
const screen = (name: string): string[] => readFileSync(join(import.meta.dirname, 'fixtures', 'prompts', `${name}.txt`), 'utf8').split('\n');

describe('readPrompt', () => {
  it("reads a permission prompt from the rule above it, with each numbered option and the cursor's", () => {
    const prompt = readPrompt(screen('permission'))!;

    expect(prompt.lines[0]).toBe(' Bash command');
    expect(prompt.lines).toContain(' Do you want to proceed?');
    expect(prompt.lines.at(-1)).toBe(' Esc to cancel · Tab to amend');
    expect(prompt.options.map((option) => [option.key, option.label.slice(0, 20), option.selected])).toEqual([
      ['1', 'Yes', true],
      ['2', 'Yes, and always allo', false],
      ['3', 'Yes, and switch to a', false],
      ['4', 'No', false],
    ]);
    expect(prompt.next).toBe(false);
  });

  it("reads a question form's options without Type something, with its tab strip, and its review step", () => {
    const form = readPrompt(screen('question-form'))!;

    expect(form.options.map((option) => [option.key, option.label])).toEqual([['1', 'Red'], ['2', 'Blue'], ['4', 'Chat about this']]);
    expect(form.next).toBe(true);
    expect(form.lines).toContain('Pick a color');

    const review = readPrompt(screen('question-review'))!;

    expect(review.options.map((option) => option.label)).toEqual(['Submit answers', 'Cancel']);
    expect(review.id).not.toBe(form.id);
  });

  it('reads a permission prompt drawn without TERM, its cursor ">", and takes a quoted list for none', () => {
    const ascii = screen('permission').map((line) => line.replace('❯', '>'));
    const prompt = readPrompt(ascii)!;

    expect(prompt.options.map((option) => [option.key, option.selected])).toEqual([['1', true], ['2', false], ['3', false], ['4', false]]);
    expect(readPrompt(['● Steps:', '', '> 1. Build', '> 2. Test', ''])).toBeNull();
    // The cursor on the last option, with the help line cut off.
    expect(readPrompt([' Do you want to proceed?', '   1. Yes', ' > 2. No'])!.options).toEqual([{ key: '1', label: 'Yes', selected: false }, { key: '2', label: 'No', selected: true }]);
  });

  it('shows the checks of a multi-select question in its labels, and finds nothing once the form is answered', () => {
    expect(readPrompt(screen('multi-select'))!.options.map((option) => option.label)).toEqual(['[✔] Apple', '[ ] Pear', '[✔] Plum', 'Chat about this']);
    expect(readPrompt(screen('answered'))).toBeNull();
    expect(readPrompt(['Some text', '  1. a list item in a reply', '  2. another'])).toBeNull();
  });

  it('finds no prompt in a sent prompt that starts with a numbered list, echoed above the input box', () => {
    const answered = screen('answered');
    const at = answered.findIndex((line) => line.startsWith('❯ Call'));
    const echoed = [...answered.slice(0, at), '❯ 1. make the search box taller', '  2. remove the toggle', '', '● Press Enter to confirm.', ...answered.slice(at + 3)];

    expect(readPrompt(echoed)).toBeNull();
    expect(readDialog(echoed)).toBeNull();
  });

  it("reads a question form with its cursor on the option under the form's own rule, which is no input box", () => {
    for (const name of ['question-form', 'multi-select']) {
      for (const cursor of ['❯', '>']) {
        const moved = screen(name).map((line) => line.replace(/^❯ 1\./, '  1.').replace(/^ {2}(\d\. Chat about this)$/, `${cursor} $1`));
        const prompt = readPrompt(moved)!;

        expect(prompt.options.find((option) => option.selected)?.label).toBe('Chat about this');
      }
    }
  });

  it('reads a permission dialog under a sent prompt that quotes "Enter to confirm"', () => {
    const rows = screen('permission');
    const at = rows.findIndex((line) => line.startsWith('❯ Run this'));
    const quoted = [...rows.slice(0, at), '❯ Explain the difference between', '  these two hints in the Console:', '  Enter to confirm and Esc to cancel', ...rows.slice(at + 1)];

    expect(readPrompt(quoted)!.options.map((option) => option.key)).toEqual(['1', '2', '3', '4']);
    expect(readDialog(quoted)?.tool).toBe('Bash');
  });

  it("reads a start prompt's unnumbered options, numbered by position, with the cursor's", () => {
    const prompt = readPrompt(screen('trust'))!;

    expect(prompt.lines[0]).toBe(' Accessing workspace:');
    expect(prompt.lines.at(-1)).toBe(' Enter to confirm · Esc to cancel');
    expect(prompt.options).toEqual([{ key: '1', label: 'No, exit', selected: true }, { key: '2', label: 'Yes, I trust this folder', selected: false }]);
    expect(prompt.next).toBe(false);
    // The input box's cursor, or a menu that does not say Enter confirms it, is no start prompt.
    expect(readPrompt(['─'.repeat(20), '❯ hello', '─'.repeat(20)])).toBeNull();
    expect(readPrompt([' ❯ No, exit', '   Yes, I trust this folder'])).toBeNull();
  });

  it('reads the folder trust prompt as Claude Code 2.1.358 words it, its hint in lowercase', () => {
    const prompt = readPrompt(screen('trust-lowercase'))!;

    expect(prompt.lines[0]).toBe(' Trust this folder?');
    expect(prompt.options).toEqual([{ key: '1', label: 'No, exit', selected: true }, { key: '2', label: 'Yes, I trust this folder', selected: false }]);
    expect(showsStartPrompt(screen('trust-lowercase').join('\n'))).toBe(true);
  });

  it('gives the same prompt the same id, and another screen another', () => {
    expect(readPrompt(screen('permission'))!.id).toBe(readPrompt([...screen('permission'), '', ''])!.id);
    expect(readPrompt(screen('permission').map((line) => line.replace('echo spike', 'echo other')))!.id).not.toBe(readPrompt(screen('permission'))!.id);
  });

  it('writes a digit, Escape or the right arrow', () => {
    expect([promptKeyData('2'), promptKeyData('escape'), promptKeyData('next')]).toEqual(['2', '\u001b', '\u001b[C']);
  });

  it("presses a numbered option's digit, and moves to an unnumbered option with the arrows, for Enter once the cursor is there", () => {
    expect(promptInput(screen('permission'), '3')).toEqual({ keys: ['3'], confirm: false });
    expect(promptInput(screen('trust'), '2')).toEqual({ keys: ['\u001b[B'], confirm: true });
    expect(promptInput(screen('trust'), '1')).toEqual({ keys: [], confirm: true });
    expect(promptInput(screen('trust'), 'escape')).toEqual({ keys: ['\u001b'], confirm: false });

    const below = screen('trust').map((line) => line.replace(' ❯ No, exit', '   No, exit').replace('   Yes, I trust', ' ❯ Yes, I trust'));

    expect(promptInput(below, '1')).toEqual({ keys: ['\u001b[A'], confirm: true });
    // The cursor moved: the same prompt, with another id.
    expect(samePrompt(readPrompt(below)!, readPrompt(screen('trust'))!)).toBe(true);
    expect(readPrompt(below)!.id).not.toBe(readPrompt(screen('trust'))!.id);
    expect(samePrompt(readPrompt(screen('permission'))!, readPrompt(screen('trust'))!)).toBe(false);
  });

  it('reads a start prompt by its cursor, not by a numbered list in its text', () => {
    const listed = screen('trust').map((line) => (line === " Claude Code'll be able to read, edit, and execute files here." ? ' 1. Read files\n 2. Run commands' : line)).join('\n').split('\n');

    expect(readPrompt(listed)!.options.map((option) => option.label)).toEqual(['No, exit', 'Yes, I trust this folder']);
    expect(promptInput(listed, '2')).toEqual({ keys: ['\u001b[B'], confirm: true });
  });

  it("reads a snapshot's visible rows as plain text", async () => {
    expect((await screenRows({ data: 'one\r\n\u001b[1mtwo\u001b[0m', cols: 20, rows: 3 })).slice(0, 2)).toEqual(['one', 'two']);
  });
});

// Permission dialogs recorded from Claude Code 2.1.346 (the permission prompts spike, steps S1 and S4), paths scrubbed.
describe('readDialog', () => {
  it("reads each permission dialog's tool, its asker and the text that shows the input", () => {
    expect(readDialog(screen('permission-subagent'))).toMatchObject({ tool: 'Bash', agentType: 'general-purpose' });
    expect(readDialog(screen('permission-subagent'))!.text).toContain('ping -n 21 127.0.0.1 > s1c.txt');
    expect(readDialog(screen('permission-bash-rule'))).toMatchObject({ tool: 'Bash', agentType: null });
    expect(readDialog(screen('permission-bash-rule'))!.text).toContain('node -e "console.log(1)"');
    expect(readDialog(screen('permission-write'))).toMatchObject({ tool: 'Write', agentType: null });
    expect(readDialog(screen('permission-edit'))).toMatchObject({ tool: 'Edit', agentType: null });
    expect(readDialog(screen('permission-webfetch'))).toMatchObject({ tool: 'WebFetch', agentType: 'web-fetch' });
    expect(readDialog(screen('permission-mcp'))).toMatchObject({ tool: 'mcp', agentType: null });
    expect(readDialog(screen('permission-exitplan'))).toMatchObject({ tool: 'ExitPlanMode', agentType: null });
  });

  // Recorded from Claude Code 2.1.348 (docs/research/claude-code-terminal.md M198), paths scrubbed.
  it('reads the PowerShell, Overwrite file, Edit notebook and Read file dialogs by their headers', () => {
    expect(readDialog(screen('permission-powershell'))).toMatchObject({ tool: 'PowerShell', agentType: null });
    expect(readDialog(screen('permission-powershell'))!.text).toContain("Start-Sleep -Seconds 45; 'slept'");
    expect(readDialog(screen('permission-overwrite'))).toMatchObject({ tool: 'Write', agentType: null });
    expect(readDialog(screen('permission-notebook'))).toMatchObject({ tool: 'NotebookEdit', agentType: null });
    expect(readDialog(screen('permission-read'))).toMatchObject({ tool: 'Read', agentType: null });
    expect(readDialog(screen('permission-read'))!.text).toContain('Read(D:\\notes\\outside.txt)');
  });

  it('reads no dialog from a question form, a start prompt or a screen with no menu', () => {
    for (const name of ['question-form', 'trust', 'answered']) {
      expect(readDialog(screen(name))).toBeNull();
    }
  });
});

describe('readPermissionDialog', () => {
  const options = (name: string) => readPermissionDialog(screen(name), 0)?.options?.map((one) => [one.key, one.kind, one.label]);

  it('reads each option of the recorded dialogs as the card offers it, leaving out what changes the mode or is unmeasured', () => {
    expect(options('permission-bash-rule')).toEqual([
      ['1', 'allow-once', 'Allow once'],
      ['2', 'allow-always', 'Allow `node *` in this project'],
      ['3', 'left-out', ''],
      ['4', 'deny', 'Deny'],
    ]);
    expect(options('permission-subagent')).toEqual([
      ['1', 'allow-once', 'Allow once'],
      ['2', 'left-out', ''],
      ['3', 'left-out', ''],
      ['4', 'deny', 'Deny'],
    ]);
    expect(options('permission-webfetch')).toEqual([
      ['1', 'allow-once', 'Allow once'],
      ['2', 'allow-always', 'Allow fetches from `example.com` in this project'],
      ['3', 'deny-field', 'Deny'],
    ]);
    expect(options('permission-mcp')?.map(([, , label]) => label)).toEqual(['Allow once', 'Allow this tool in this project', 'Deny']);
    expect(options('permission-edit')?.map(([, kind]) => kind)).toEqual(['allow-once', 'left-out', 'deny']);
    expect(options('permission-powershell')).toEqual([
      ['1', 'allow-once', 'Allow once'],
      ['2', 'deny', 'Deny'],
    ]);
    expect(options('permission-read')?.map(([, kind]) => kind)).toEqual(['allow-once', 'left-out', 'deny']);
    expect(options('permission-notebook')?.map(([, kind]) => kind)).toEqual(['allow-once', 'left-out', 'deny']);
    expect(readPermissionDialog(screen('permission-bash-rule'), 0)?.amend).toBe(true);
    expect(readPermissionDialog(screen('question-form'), 0)).toBeNull();
  });

  it('offers no option of a dialog with one it does not know, or one whose label wraps onto the next line', () => {
    const rows = screen('permission-bash-rule').map((row) => row.replace('4. No', '4. Maybe later'));
    const wrapped = screen('permission-bash-rule').flatMap((row) => (row.includes('2. Yes, and') ? ['   2. Yes, and don’t ask again for: node', '      *'] : [row]));

    expect(readPermissionDialog(rows, 0)?.options).toBeNull();
    expect(readPermissionDialog(wrapped, 0)?.options).toBeNull();
  });

  it('offers the options of a narrow dialog where only one the card leaves out wraps', () => {
    // Recorded from Claude Code 2.1.356 at 60 columns (M188).
    expect(options('permission-gutter-wrapped')).toEqual([
      ['1', 'allow-once', 'Allow once'],
      ['2', 'allow-always', 'Allow `node *` in this project'],
      ['3', 'left-out', ''],
      ['4', 'deny', 'Deny'],
    ]);
  });

  it('reads "Tab to amend" as Claude Code writes it in either case', () => {
    expect(readPermissionDialog(screen('permission'), 0)?.amend).toBe(true);
  });

  it("keeps a dialog's identity as its countdown ticks, but not as its cursor moves, and reads the countdown as when it runs out", () => {
    const rows = screen('permission-bash-rule');
    const counting = (clock: string) => [...rows.slice(0, -1), ` Claude will automatically block this request in ${clock}`, rows.at(-1)!];
    const moved = rows.map((row) => row.replace(' ❯ 1. Yes', '   1. Yes').replace('   2. Yes, and', ' ❯ 2. Yes, and'));

    expect(readPermissionDialog(moved, 0)?.identity).not.toBe(readPermissionDialog(rows, 0)?.identity);
    expect(readPermissionDialog(counting('1:42'), 1_000)?.identity).toBe(readPermissionDialog(counting('1:41'), 1_000)?.identity);
    expect(readPermissionDialog(counting('1:42'), 1_000)?.expires).toBe(103_000);
  });
});

describe('dialogSteps', () => {
  const subagent = screen('permission-subagent');
  const dialog = readPermissionDialog(subagent, 0)!;
  const same = (shown: { tool: string; agentType: string | null }) => shown.tool === 'Bash' && shown.agentType === 'general-purpose';
  const option = (key: string) => dialog.options!.find((one) => one.key === key)!;
  const on = (rows: string[], key: string, label: string) => rows.map((row) => row.replace('❯ 1. Yes', '  1. Yes').replace(/^\s*(❯ )?4\. No.*$/, ` ❯ 4. ${label}`)).filter((row) => key === '' || row !== '');
  const gone = ['● Bash(ping -n 21 127.0.0.1 > s1c.txt)', '  ⎿  Running…', '', '> '];

  it("presses an allow's digit, which took once the dialog left", () => {
    const [step] = dialogSteps(dialog, option('1'), '', same);

    expect(step!.data).toBe('1');
    expect(step!.took(subagent)).toBe(false);
    expect(step!.took(gone)).toBe(true);
  });

  it('denies with the words through Tab-amend: the cursor to No, Tab, the words as one paste, then Enter, each checked on the screen', () => {
    const steps = dialogSteps(dialog, option('4'), 'Use the file name\nother.txt instead', same);

    expect(steps.map((one) => one.data)).toEqual(['\u001b[B\u001b[B\u001b[B', '\t', '\u001b[200~Use the file name other.txt instead\u001b[201~', '\r']);
    expect(steps[0]!.took(subagent)).toBe(false);
    expect(steps[0]!.took(on(subagent, '4', 'No'))).toBe(true);
    expect(steps[1]!.took(on(subagent, '4', 'No'))).toBe(false);
    expect(steps[1]!.took(on(subagent, '4', 'No, and tell Claude what to do differently'))).toBe(true);
    expect(steps[2]!.took(on(subagent, '4', 'No, and tell Claude what to do differently'))).toBe(false);
    expect(steps[2]!.took(on(subagent, '4', 'No, Use the file name other.txt instead'))).toBe(true);
    expect(steps[3]!.took(on(subagent, '4', 'No, Use the file name other.txt instead'))).toBe(false);
    expect(steps[3]!.took(gone)).toBe(true);
  });

  it('never takes a screen as the step done when the cursor is on another option, or the field still shows its placeholder', () => {
    const steps = dialogSteps(dialog, option('4'), 'differently', same);
    const yesUnderCursor = subagent.map((row) => row.replace('❯ 1. Yes', '  1. Yes').replace(/^\s*4\. No$/, ' ❯ 4. Yes'));

    expect(steps[0]!.took(yesUnderCursor)).toBe(false);
    expect(steps[2]!.took(on(subagent, '4', 'No, and tell Claude what to do differently'))).toBe(false);
    expect(steps[2]!.took(on(subagent, '4', 'No, differently'))).toBe(true);
  });

  it('sends the fixed words for an empty Deny, and a plain No with no field as its digit', () => {
    expect(dialogSteps(dialog, option('4'), '  ', same)[2]!.data).toBe(`\u001b[200~${EMPTY_DENY}\u001b[201~`);

    const plain = { ...dialog, amend: false };

    expect(dialogSteps(plain, option('4'), 'ignored', same).map((one) => one.data)).toEqual(['4']);
  });
});
