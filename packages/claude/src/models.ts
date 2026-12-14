import type { HarnessModel, HarnessModels, ModelProvider } from '@volant/shared/models';
import { claudeModel, claudeModelIds } from './transcript/context.js';
import { CLAUDE_ALIAS_FAMILIES as ALIASES } from './settings.js';

/** The efforts Claude Code's `--effort` takes (2.1.346's help), lowest first. */
export const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

/** The effort a model runs at where none chosen applies to it (operator decision 2026-12-14). */
const LISTED_EFFORT = 'medium';

/** The family whose newest model fills in Settings' Claude model once (operator decision 2026-12-14). */
const MARKED_FAMILY = 'opus';

/** Families whose models take no effort. */
const NO_EFFORT = new Set(['haiku']);

/** The oldest generation the catalog offers. */
const OLDEST = [4, 5];

export const ANTHROPIC: ModelProvider = { id: 'anthropic', label: 'Anthropic' };

const capital = (word: string): string => `${word[0]!.toUpperCase()}${word.slice(1)}`;

/** A full Claude model ID as family and generation, such as `claude-opus-5-5` → opus 5.5; null for another shape. */
function placed(id: string): { family: string; version: number[] } | null {
  const match = /^claude-([a-z]+)-(\d+)(?:-(\d+))?$/.exec(id);

  return match === null ? null : { family: match[1]!, version: [Number(match[2]), ...(match[3] === undefined ? [] : [Number(match[3])])] };
}

const newer = (a: number[], b: number[]): number => (b[0]! - a[0]!) || ((b[1] ?? 0) - (a[1] ?? 0));

/**
 * Claude Code's models as Volant Code's catalog knows them, since Claude Code has no list command: each family's alias, then its IDs from
 * 4.5 on, newest first, from the context table. The newest Opus is the one marked, and each model that takes efforts lists Medium as its own.
 */
export function claudeCatalog(at: number): HarnessModels {
  const base = { harness: 'claude', provider: ANTHROPIC.id, coding: null, speeds: [], isDefault: false, from: 'catalog' as const, hidden: false, via: 'sign-in' as const };
  const ids = claudeModelIds().flatMap((id) => {
    const found = placed(id);

    return found === null || newer(found.version, OLDEST) > 0 ? [] : [{ id, ...found }];
  });
  // The aliased families first, in Claude Code's order, then the others.
  const families = [...new Set([...ALIASES, ...ids.map((one) => one.family)])].filter((family) => ids.some((one) => one.family === family));
  const efforts = (family: string) => (NO_EFFORT.has(family) ? { efforts: [] } : { efforts: [...CLAUDE_EFFORTS], defaultEffort: LISTED_EFFORT });
  const models: HarnessModel[] = families.flatMap((family) => [
    ...(ALIASES.includes(family) ? [{ ...base, id: family, label: `${capital(family)} (newest)`, family, alias: true, ...efforts(family) }] : []),
    ...ids
      .filter((one) => one.family === family)
      .sort((a, b) => newer(a.version, b.version))
      .map(({ id, version }, at) => {
        const generation = version.join('.');
        const window = claudeModel(id)?.window;

        return { ...base, id, label: `${capital(family)} ${generation}`, family, generation, ...efforts(family), isDefault: family === MARKED_FAMILY && at === 0, ...(window === undefined ? {} : { contextWindow: window }) };
      }),
  ]);

  return { from: 'catalog', at, models, providers: [ANTHROPIC] };
}
