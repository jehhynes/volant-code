import { describe, expect, it } from 'vitest';
import { codexPrompt, tomlString } from '../args.js';
import { CODEX_SETTINGS, isCodexPermissionMode } from '../settings.js';

describe('isCodexPermissionMode', () => {
  it('accepts only the three shared modes', () => {
    expect(['acceptEdits', 'auto', 'bypassPermissions'].every(isCodexPermissionMode)).toBe(true);
    expect(['plan', 'dontAsk', 'default'].some(isCodexPermissionMode)).toBe(false);
    expect([CODEX_SETTINGS.permissionModes, CODEX_SETTINGS.fields.find((field) => field.key === 'permissionMode')?.default]).toEqual([['acceptEdits', 'auto', 'bypassPermissions'], 'auto']);
  });
});

describe('tomlString', () => {
  it('escapes quotes, backslashes, newlines and DEL', () => {
    expect(tomlString('say "hi"\\\nnext\u007f')).toBe('"say \\"hi\\"\\\\\\nnext\\u007F"');
  });
});

describe('codexPrompt', () => {
  it('turns a leading slash skill into a dollar skill and keeps its arguments', () => {
    expect(codexPrompt('/plan-feature 15619')).toBe('$plan-feature 15619');
    expect(codexPrompt('/review-pr pr:123 publish')).toBe('$review-pr pr:123 publish');
    expect(codexPrompt('/support:process')).toBe('$support:process');
  });

  it('leaves a path, a slash later in the prompt and a plain prompt alone', () => {
    expect(codexPrompt('/d/git/widgets is the repo')).toBe('/d/git/widgets is the repo');
    expect(codexPrompt('Run /plan-feature 1')).toBe('Run /plan-feature 1');
    expect(codexPrompt('Fix the bug')).toBe('Fix the bug');
  });
});
