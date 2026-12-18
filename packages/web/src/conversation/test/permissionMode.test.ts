import { describe, expect, it, vi } from 'vitest';
import { permissionLabel, sessionPermission, targetPermission } from '../permissionMode.js';

const MODES = ['acceptEdits', 'auto', 'bypassPermissions'];

describe('permission modes', () => {
  it('names the three shared modes, and the retired ones a running session may still show', () => {
    expect(MODES.map(permissionLabel)).toEqual(['Accept edits', 'Auto', 'Bypass permissions']);
    expect(['plan', 'manual', 'default', 'dontAsk', 'accept-edits'].map(permissionLabel)).toEqual(['Plan', 'Manual', 'Default', 'Do not ask', 'Accept edits']);
  });

  it('shows a session still in a retired mode as current, listed first, and offers the three', () => {
    const pick = vi.fn();
    const section = sessionPermission({ harness: 'codex', permissionMode: { current: 'dontAsk', choices: MODES, restart: false, refusal: null } }, false, null, pick)!;

    expect(section.choices.map((one) => [one.value, one.label, one.icon])).toEqual([['dontAsk', 'Do not ask', 'circle-slash'], ['acceptEdits', 'Accept edits', 'edit'], ['auto', 'Auto', 'sparkle'], ['bypassPermissions', 'Bypass permissions', 'shield']]);
    expect(section.chosen).toBe('dontAsk');
    section.pick('auto');
    expect(pick).toHaveBeenCalledWith('auto');

    const current = sessionPermission({ harness: 'codex', permissionMode: { current: 'auto', choices: MODES, restart: false, refusal: null } }, false, null, pick)!;
    expect(current.choices.map((one) => one.value)).toEqual(MODES);
  });

  it("carries a session's mode to another harness under the same ID", () => {
    const section = targetPermission({ id: 'antigravity', label: 'Antigravity', icon: 'M0 0', permissions: { modes: MODES, default: 'acceptEdits' } }, [undefined, 'bypassPermissions', 'auto'], () => {})!;

    expect([section.chosen, section.bypass]).toEqual(['bypassPermissions', 'Bypass permissions']);
  });
});
