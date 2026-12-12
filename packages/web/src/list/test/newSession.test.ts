import { describe, expect, it } from 'vitest';
import type { ShownModel } from '@volant/shared/models';
import { harnessChoice, OTHER_MODEL } from '../newSession.js';
import { sentModel } from '../modelSelect.js';

const shown = (id: string, patch: Partial<ShownModel> = {}): ShownModel => ({ harness: 'claude', id, label: id, coding: null, efforts: [], speeds: [], isDefault: false, from: 'listed', hidden: false, via: 'sign-in', shown: true, rule: 'newest', ...patch });

describe("the draft's Model list as sent", () => {
  const list = [shown('opus', { family: 'opus', alias: true, shown: false, rule: 'alias' }), shown('claude-opus-5-5', { family: 'opus' }), shown('claude-opus-5-1', { family: 'opus', shown: false, rule: 'older' }), shown('custom')];

  it("follows the family of a choice that is its family's newest, and sends any other as its ID alone", () => {
    expect(sentModel('claude-opus-5-5', 'claude-opus-5-5', list)).toEqual({ model: 'claude-opus-5-5', modelRef: { follow: 'opus' } });
    expect(sentModel('claude-opus-5-1', 'claude-opus-5-1', list)).toEqual({ model: 'claude-opus-5-1' });
    // An alias, which an earlier build's list offers, follows its family; a model with no family, a typed name, Default, and a harness with no list send the ID alone.
    expect(sentModel('opus', 'opus', list)).toEqual({ model: 'opus', modelRef: { follow: 'opus' } });
    expect(sentModel('custom', 'custom', list)).toEqual({ model: 'custom' });
    expect(sentModel('claude-opus-5-5', OTHER_MODEL, list)).toEqual({ model: 'claude-opus-5-5' });
    expect(sentModel(null, '', list)).toEqual({ model: null });
    expect(sentModel('claude-opus-5-5', 'claude-opus-5-5', undefined)).toEqual({ model: 'claude-opus-5-5' });
  });
});

const CLAUDE = { id: 'claude', label: 'Claude' };
const BETA = { id: 'beta', label: 'Beta' };

describe("New session's harness", () => {
  it('takes the harness asked for when it is offered, with no note', () => {
    expect(harnessChoice('beta', 'claude', [CLAUDE, BETA], { claude: 'ready', beta: 'signed-out' }, { codex: 'Codex is not installed.' })).toEqual({ harness: 'beta', note: null });
  });

  it('takes the default when it is Ready and the harness asked for is not offered, saying why', () => {
    expect(harnessChoice('codex', 'claude', [BETA, CLAUDE], { beta: 'ready', claude: 'ready' }, { codex: 'Codex is not installed.' })).toEqual({ harness: 'claude', note: 'Codex is not installed. Using Claude instead.' });
  });

  it('takes the first Ready harness over a default that is offered but not Ready, then that default, then the first offered', () => {
    expect(harnessChoice('codex', 'claude', [BETA, CLAUDE], { beta: 'ready', claude: 'signed-out' }, { codex: 'Codex is not installed.' })).toEqual({ harness: 'beta', note: 'Codex is not installed. Using Beta instead.' });
    expect(harnessChoice('codex', 'claude', [BETA, CLAUDE], { beta: 'checking', claude: 'signed-out' }, { codex: 'Codex is not installed.' })).toEqual({ harness: 'claude', note: 'Codex is not installed. Using Claude instead.' });
  });

  it('takes the first Ready harness when neither is offered, then the first offered', () => {
    expect(harnessChoice('codex', 'codex', [CLAUDE, BETA], { claude: 'signed-out', beta: 'ready' }, { codex: 'Codex is off in Settings.' })).toEqual({ harness: 'beta', note: 'Codex is off in Settings. Using Beta instead.' });
    expect(harnessChoice('codex', 'codex', [CLAUDE, BETA], { claude: 'checking', beta: 'signed-out' }, { codex: 'Codex is off in Settings.' })).toEqual({ harness: 'claude', note: 'Codex is off in Settings. Using Claude instead.' });
  });

  it('takes none when none is offered', () => {
    expect(harnessChoice('codex', 'codex', [], {}, { codex: 'Codex is not installed.' })).toEqual({ harness: '', note: null });
  });
});
