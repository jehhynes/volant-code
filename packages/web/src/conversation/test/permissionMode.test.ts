import { describe, expect, it, vi } from 'vitest';
import { draftMode, keepPermissionMode, listedMode, permissionLabel, sessionPermission, startPermission } from '../permissionMode.js';

const MODES = ['acceptEdits', 'auto', 'bypassPermissions'];

describe('permission modes', () => {
  it('names the three shared modes, and the retired ones a running session may still show', () => {
    expect(MODES.map(permissionLabel)).toEqual(['Accept edits', 'Auto', 'Bypass permissions']);
    expect(['plan', 'manual', 'default', 'dontAsk', 'accept-edits'].map(permissionLabel)).toEqual(['Plan', 'Manual', 'Default', 'Do not ask', 'Accept edits']);
  });

  it('shows a session still in a retired mode as current, listed first, and offers the three', () => {
    const pick = vi.fn();
    const section = sessionPermission({ harness: 'codex', permissionMode: { current: 'dontAsk', choices: MODES, restart: false, refusal: null } }, null, pick)!;

    expect(section.choices.map((one) => [one.value, one.label, one.icon])).toEqual([['dontAsk', 'Do not ask', 'circle-slash'], ['acceptEdits', 'Accept edits', 'edit'], ['auto', 'Auto', 'sparkle'], ['bypassPermissions', 'Bypass permissions', 'shield']]);
    expect(section.chosen).toBe('dontAsk');
    section.pick('auto');
    expect(pick).toHaveBeenCalledWith('auto');

    const current = sessionPermission({ harness: 'codex', permissionMode: { current: 'auto', choices: MODES, restart: false, refusal: null } }, null, pick)!;
    expect(current.choices.map((one) => one.value)).toEqual(MODES);
  });

  it("carries a session's mode to another harness under the same ID", () => {
    expect(listedMode({ id: 'antigravity', label: 'Antigravity', icon: 'M0 0', permissions: { modes: MODES, default: 'acceptEdits' } }, [undefined, 'bypassPermissions', 'auto'])).toBe('bypassPermissions');
  });

  it("starts a draft in the shown session's mode, else its harness's in Settings, and keeps it through a change of harness, environment or playbook, Bypass shield included", () => {
    const mark = (id: string, fallback = 'auto') => ({ id, label: id, icon: 'M0 0', permissions: { modes: MODES, default: fallback } });

    expect(draftMode(mark('claude'), {})).toBe('auto');
    expect(draftMode(mark('claude'), {}, 'bypassPermissions')).toBe('bypassPermissions');
    // A mode the harness does not list is not shown.
    expect(draftMode(mark('claude'), {}, 'plan')).toBe('auto');
    expect(draftMode({ id: 'none', label: 'none', icon: '' }, {})).toBeNull();

    // The mode shown is pinned as the choice changes harness: the new harness's own setting does not replace it.
    const kept = keepPermissionMode({ harness: 'codex', model: { id: 'gpt-a' } }, 'claude', 'bypassPermissions');

    expect(kept).toEqual({ harness: 'codex', model: { id: 'gpt-a' }, permission: { harness: 'codex', mode: 'bypassPermissions' } });
    expect(draftMode(mark('codex', 'acceptEdits'), kept)).toBe('bypassPermissions');

    const section = startPermission(mark('codex'), kept, draftMode(mark('codex'), kept), () => {})!;

    expect([section.choices.map((one) => one.value), section.chosen, section.choices.find((one) => one.value === section.chosen)?.bypass]).toEqual([MODES, 'bypassPermissions', true]);

    // Only a pick changes it.
    const pick = vi.fn();

    startPermission(mark('codex'), kept, 'bypassPermissions', pick)!.pick('auto');
    expect(pick).toHaveBeenCalledWith({ ...kept, permission: { harness: 'codex', mode: 'auto' } });
  });
});
