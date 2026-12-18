import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HarnessModel } from '@volant/shared/models';
import { seedModel } from '../modelSeed.js';
import { BUILT_IN_HARNESSES } from '../../test/harnesses.js';
import { tempHome } from '../../test/helpers.js';
import { TEST_PLUGINS } from '../../test/sourcePlugins.js';

let temp: ReturnType<typeof tempHome>;
let dir: string;

beforeEach(() => {
  temp = tempHome();
  dir = join(temp.home, '.volant');
  mkdirSync(dir, { recursive: true });
});

afterEach(() => {
  temp.remove();
});

const model = (id: string, extra: Partial<HarnessModel> = {}): HarnessModel => ({ harness: 'claude', id, label: id, family: 'opus', coding: null, efforts: ['low', 'medium', 'high'], defaultEffort: 'medium', speeds: [], isDefault: false, from: 'catalog', hidden: false, via: 'sign-in', ...extra });

/** Claude's list: the alias, marked too, then the newest Opus, marked, then an older one and another family's. */
const LIST = { models: [model('opus', { alias: true, isDefault: true }), model('opus-9', { isDefault: true }), model('opus-8'), model('sonnet-9', { family: 'sonnet' })] };

const file = (): Record<string, unknown> => JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')) as Record<string, unknown>;

/** Seeds Claude from `list` over settings.json holding `settings` (none for undefined); returns the log and how often the settings were put in force. */
function seed(settings: unknown, list: { models: HarnessModel[] } = LIST): { logged: string[]; loads: number } {
  const logged: string[] = [];
  let loads = 0;

  if (settings !== undefined) writeFileSync(join(dir, 'settings.json'), typeof settings === 'string' ? settings : JSON.stringify(settings, null, 2));
  seedModel({ configDir: dir, harnesses: BUILT_IN_HARNESSES, plugins: TEST_PLUGINS, enabled: new Set(), recorded: {}, loadNow: () => loads++, log: (line, level) => logged.push(`${level ?? 'info'} ${line}`) }, 'claude', list);

  return { logged, loads };
}

describe('seedModel', () => {
  it("writes the marked model once, following its family as its newest, with its listed effort, keeping the file's other keys", () => {
    const first = seed({ sessions: { concurrency: 3 }, harnesses: { claude: { permissionMode: 'acceptEdits' } } });

    expect(file()).toEqual({ sessions: { concurrency: 3 }, harnesses: { claude: { permissionMode: 'acceptEdits', model: { follow: 'opus' }, effort: 'medium' } } });
    expect(first).toEqual({ logged: ["info harnesses: set Claude's model to opus-9 · medium; change it in Settings › Models and harnesses."], loads: 1 });

    // Set now, so the next list read leaves it alone, though another model is marked.
    const text = readFileSync(join(dir, 'settings.json'), 'utf8');
    expect(seed(undefined, { models: [model('opus-10', { isDefault: true }), ...LIST.models] })).toEqual({ logged: [], loads: 0 });
    expect(readFileSync(join(dir, 'settings.json'), 'utf8')).toBe(text);
  });

  it('creates settings.json when there is none', () => {
    seed(undefined);
    expect(file()).toEqual({ harnesses: { claude: { model: { follow: 'opus' }, effort: 'medium' } } });
  });

  it('pins the ID of a marked model that is not its family\'s newest, and keeps an effort already chosen', () => {
    seed({ harnesses: { claude: { effort: 'high' } } }, { models: [model('opus-9'), model('opus-8', { isDefault: true })] });
    expect(file()).toEqual({ harnesses: { claude: { model: 'opus-8', effort: 'high' } } });
  });

  it('takes an empty model, and the "default" an older build wrote, as none', () => {
    for (const unset of ['', 'default', '  ']) {
      seed({ harnesses: { claude: { model: unset } } });
      expect(file()).toEqual({ harnesses: { claude: { model: { follow: 'opus' }, effort: 'medium' } } });
    }
  });

  it('keeps a model already chosen, pinned or followed, filling in only an effort it lacks, and leaves a value it cannot read', () => {
    for (const chosen of ['opus-8', { follow: 'sonnet' }]) {
      const settings = { harnesses: { claude: { model: chosen, effort: 'high' } } };

      expect(seed(settings)).toEqual({ logged: [], loads: 0 });
      expect(file()).toEqual(settings);
      expect(seed({ harnesses: { claude: { model: chosen } } })).toEqual({ logged: ["info harnesses: set Claude's effort to medium; change it in Settings › Models and harnesses."], loads: 1 });
      expect(file()).toEqual({ harnesses: { claude: { model: chosen, effort: 'medium' } } });
    }

    for (const unread of [{ harnesses: { claude: { model: { folow: 'sonnet' } } } }, { harnesses: { claude: 'opus' } }, { harnesses: [] }]) {
      writeFileSync(join(dir, 'settings.json'), JSON.stringify(unread));
      seedModel({ configDir: dir, harnesses: BUILT_IN_HARNESSES, plugins: TEST_PLUGINS, enabled: new Set(), recorded: {}, loadNow: () => undefined, log: () => undefined }, 'claude', LIST);
      expect(file()).toEqual(unread);
    }
  });

  it('never picks a model the list does not mark, nor a marked alias', () => {
    const settings = { harnesses: { claude: { model: '' } } };

    expect(seed(settings, { models: [model('opus', { alias: true, isDefault: true }), model('opus-9')] })).toEqual({ logged: [], loads: 0 });
    expect(file()).toEqual(settings);
  });

  it('writes nothing to a file it cannot save, saying why, or to one that is not JSON', () => {
    const invalid = { sessions: { concurrency: 99 } };
    const refused = seed(invalid);

    expect(file()).toEqual(invalid);
    expect(refused.loads).toBe(0);
    expect(refused.logged).toEqual([expect.stringMatching(/^warn harnesses: Claude's model was not set: .*sessions\.concurrency/)]);

    expect(seed('{ not json')).toEqual({ logged: [], loads: 0 });
    expect(readFileSync(join(dir, 'settings.json'), 'utf8')).toBe('{ not json');
  });
});
