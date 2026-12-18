// Permission modes an earlier build offered, converted where settings.json still names them (operator decision 2026-12-18).
import type { HarnessDeclarations } from '../contract/harness.js';

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Each retired mode's replacement: the modes that asked more, and Antigravity's own ID, become Accept edits; Do not ask becomes Auto. */
const RETIRED: Readonly<Record<string, string>> = { manual: 'acceptEdits', default: 'acceptEdits', plan: 'acceptEdits', 'accept-edits': 'acceptEdits', dontAsk: 'auto' };

/**
 * settings.json's value with every retired permission mode replaced, in each harness's settings and each playbook, and a line per change, such
 * as `playbooks.fix.permissionMode plan → acceptEdits`; the value itself when none names one.
 */
export function retirePermissionModes(value: unknown, harnesses: HarnessDeclarations): { value: unknown; changed: string[] } {
  if (!isObject(value)) return { value, changed: [] };

  const changed: string[] = [];
  const retire = (entry: unknown, key: string, path: string): unknown => {
    const mode = isObject(entry) ? entry[key] : undefined;
    const next = typeof mode === 'string' ? RETIRED[mode] : undefined;
    if (next === undefined) return entry;
    changed.push(`${path}.${key} ${String(mode)} → ${next}`);
    return { ...(entry as Json), [key]: next };
  };
  const next: Json = { ...value };

  if (isObject(value['harnesses'])) {
    const own = value['harnesses'];
    next['harnesses'] = Object.fromEntries(Object.entries(own).map(([id, entry]) => {
      const key = harnesses.find(([one]) => one === id)?.[1].settings.launch.permissionMode;
      return [id, key === undefined ? entry : retire(entry, key, `harnesses.${id}`)];
    }));
  }

  if (isObject(value['playbooks'])) {
    next['playbooks'] = Object.fromEntries(Object.entries(value['playbooks']).map(([name, entry]) => [name, retire(entry, 'permissionMode', `playbooks.${name}`)]));
  }

  return changed.length === 0 ? { value, changed } : { value: next, changed };
}

/** The settings warning that says once which settings a load converted. */
export function retiredModesWarning(changed: readonly string[]): string {
  return `Plan, Manual, Default and Do not ask are no longer permission modes, so settings.json now names Accept edits or Auto in their place: ${changed.join('; ')}.`;
}
