import { describe, expect, it } from 'vitest';
import { retiredModesWarning, retirePermissionModes } from '../retiredModes.js';
import { HARNESSES } from '../../harnesses/test/harnesses.js';

describe('retirePermissionModes', () => {
  it('replaces each retired mode in harness settings and playbooks, naming each change, and leaves the rest', () => {
    const value = {
      sessions: { concurrency: 2 },
      harnesses: { claude: { permissionMode: 'manual', model: 'opus' }, codex: { permissionMode: 'dontAsk' }, other: { permissionMode: 'plan' } },
      playbooks: {
        'dev:plan': { description: 'Plan it', permissionMode: 'plan', template: 'Plan.' },
        'dev:agy': { description: 'Agy', permissionMode: 'accept-edits', template: 'Go.' },
        'dev:default': { description: 'Default', permissionMode: 'default', template: 'Go.' },
        'dev:auto': { description: 'Auto', permissionMode: 'auto', template: 'Go.' },
        'dev:none': { description: 'None', template: 'Go.' },
      },
    };

    const { value: next, changed } = retirePermissionModes(value, HARNESSES);

    expect(next).toEqual({
      sessions: { concurrency: 2 },
      // A harness no declaration names keeps its keys.
      harnesses: { claude: { permissionMode: 'acceptEdits', model: 'opus' }, codex: { permissionMode: 'auto' }, other: { permissionMode: 'plan' } },
      playbooks: {
        'dev:plan': { description: 'Plan it', permissionMode: 'acceptEdits', template: 'Plan.' },
        'dev:agy': { description: 'Agy', permissionMode: 'acceptEdits', template: 'Go.' },
        'dev:default': { description: 'Default', permissionMode: 'acceptEdits', template: 'Go.' },
        'dev:auto': { description: 'Auto', permissionMode: 'auto', template: 'Go.' },
        'dev:none': { description: 'None', template: 'Go.' },
      },
    });
    expect(changed).toEqual([
      'harnesses.claude.permissionMode manual → acceptEdits',
      'harnesses.codex.permissionMode dontAsk → auto',
      'playbooks.dev:plan.permissionMode plan → acceptEdits',
      'playbooks.dev:agy.permissionMode accept-edits → acceptEdits',
      'playbooks.dev:default.permissionMode default → acceptEdits',
    ]);
    expect(retiredModesWarning(changed.slice(0, 1))).toBe(
      'Plan, Manual, Default and Do not ask are no longer permission modes, so settings.json now names Accept edits or Auto in their place: harnesses.claude.permissionMode manual → acceptEdits.',
    );
  });

  it('returns the value itself when it names no retired mode', () => {
    const value = { harnesses: { claude: { permissionMode: 'auto' } }, playbooks: { 'dev:x': { permissionMode: 'bypassPermissions' } } };

    expect(retirePermissionModes(value, HARNESSES)).toEqual({ value, changed: [] });
    expect(retirePermissionModes(value, HARNESSES).value).toBe(value);
    expect(retirePermissionModes(null, HARNESSES)).toEqual({ value: null, changed: [] });
  });
});
