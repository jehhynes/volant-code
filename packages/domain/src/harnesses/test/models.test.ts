import { describe, expect, it } from 'vitest';
import type { HarnessModel } from '@volant/shared/models';
import { launchedId, modelsShown, resolveChoice, shownSwitches, switchTarget } from '../models.js';

const model = (id: string, fields: Partial<HarnessModel> = {}): HarnessModel => ({ harness: 'acme', id, label: id, coding: null, efforts: ['low', 'high'], speeds: [], isDefault: false, from: 'listed', hidden: false, via: 'sign-in', ...fields });

const list = {
  models: [
    model('big', { family: 'big', alias: true }),
    model('big-2', { family: 'big', generation: '2', speeds: ['standard', 'fast'] }),
    model('big-1', { family: 'big', generation: '1' }),
    model('small-3', { family: 'small', generation: '3', efforts: [] }),
  ],
};

describe('resolveChoice', () => {
  it('takes each field from the first layer that sets it, leaving out layers for another harness', () => {
    expect(resolveChoice('acme', [{ harness: 'beta', model: { id: 'x' }, effort: 'high' }, { effort: 'low' }, { model: { id: 'big-1' }, effort: 'high', speed: 'fast' }], list)).toEqual({
      harness: 'acme',
      requested: { id: 'big-1' },
      launched: 'big-1',
      effort: 'low',
      speed: null,
    });
  });

  it('launches the harness default with no model, and keeps a custom ID', () => {
    expect(resolveChoice('acme', [null, undefined, {}], list)).toEqual({ harness: 'acme', requested: 'default', launched: null, effort: null, speed: null });
    expect(resolveChoice('acme', [{ model: { id: 'custom-9' }, effort: 'high' }], list)).toMatchObject({ launched: 'custom-9', effort: 'high' });
    expect(resolveChoice('acme', [{ model: { id: 'custom-9' }, effort: 'ultra' }], list)).toMatchObject({ effort: null });
  });

  it('drops an effort the model does not take, and keeps an explicit standard speed', () => {
    expect(resolveChoice('acme', [{ model: { id: 'small-3' }, effort: 'high' }], list).effort).toBeNull();
    expect(resolveChoice('acme', [{ model: { id: 'big-2' }, speed: 'fast' }], list).speed).toBe('fast');
    expect(resolveChoice('acme', [{ model: { id: 'big-2' }, speed: 'standard' }], list).speed).toBe('standard');
    expect(resolveChoice('acme', [{ model: { id: 'big-1' }, speed: 'fast' }], list).speed).toBeNull();
  });

  it('follows a family through its alias, else its newest ID', () => {
    expect(resolveChoice('acme', [{ model: { follow: 'big' } }], list).launched).toBe('big');
    expect(launchedId({ follow: 'small' }, list.models)).toBe('small-3');
    expect(launchedId({ follow: 'none' }, list.models)).toBeNull();
    expect(resolveChoice('acme', [{ model: { follow: 'big' } }], null)).toMatchObject({ requested: { follow: 'big' }, launched: null });
    // With no list read yet, effort and speed are kept unchecked.
    expect(resolveChoice('acme', [{ effort: 'ultra', speed: 'fast' }], null)).toMatchObject({ effort: 'ultra', speed: 'fast' });
    // The alias runs the family's newest, whose speeds it takes.
    expect(resolveChoice('acme', [{ model: { follow: 'big' }, speed: 'fast' }], list).speed).toBe('fast');
  });

  it('checks the harness default against its listed default model', () => {
    const listed = { models: [model('a', { isDefault: true, efforts: ['low'] }), model('b', { efforts: ['high'] })] };

    expect(resolveChoice('acme', [{ effort: 'high' }], listed).effort).toBeNull();
    expect(resolveChoice('acme', [{ effort: 'low' }], listed).effort).toBe('low');
    expect(resolveChoice('acme', [{ effort: 'high' }], { models: listed.models.map((one) => ({ ...one, isDefault: false })) }).effort).toBe('high');
  });
});

describe('modelsShown', () => {
  const models = [
    model('alias', { family: 'big', alias: true }),
    model('big-2', { family: 'big', generation: '2' }),
    model('big-1', { family: 'big', generation: '1' }),
    model('image', { coding: false }),
    model('secret', { hidden: true }),
    model('gem-4', { provider: 'google', via: 'endpoint', family: 'gem' }),
    model('own-2', { provider: 'acme', via: 'endpoint', family: 'own' }),
  ];
  const rules = (shown: ReturnType<typeof modelsShown>) => shown.map((one) => [one.id, one.shown, one.rule]);

  it('applies eligibility, then generations, hiding other companies through an endpoint', () => {
    expect(rules(modelsShown(models, shownSwitches({}), 'newest', 'acme'))).toEqual([
      ['alias', false, 'alias'],
      ['big-2', true, 'newest'],
      ['big-1', false, 'older'],
      ['image', false, 'not-coding'],
      ['secret', false, 'harness-hidden'],
      ['gem-4', false, 'endpoint'],
      ['own-2', true, 'newest'],
    ]);
    expect(modelsShown(models, shownSwitches({}), 'every', 'acme').find((one) => one.id === 'big-1')).toMatchObject({ shown: true, rule: 'every' });
  });

  it('keeps the family newest whatever a switch on one generation says, so no older one counts as newest', () => {
    const family = [model('big-2', { family: 'big' }), model('big-1', { family: 'big' })];

    expect(rules(modelsShown(family, shownSwitches({ models: { 'big-2': 'hidden' } }), 'newest', undefined))).toEqual([
      ['big-2', false, 'you'],
      ['big-1', false, 'older'],
    ]);
    expect(rules(modelsShown(family, shownSwitches({ models: { 'big-2': 'shown' } }), 'newest', undefined))).toEqual([
      ['big-2', true, 'you'],
      ['big-1', false, 'older'],
    ]);
    // A newest the harness hides leaves the next generation the newest that can show.
    expect(rules(modelsShown([model('big-3', { family: 'big', hidden: true }), ...family], shownSwitches({}), 'newest', undefined)).slice(1)).toEqual([
      ['big-2', true, 'newest'],
      ['big-1', false, 'older'],
    ]);
  });

  it('lets a model switch win over its provider switch, and neither over eligibility', () => {
    const switches = shownSwitches({ models: { 'big-1': 'shown', secret: 'shown', bad: 'maybe' }, providers: { google: 'shown', acme: 'hidden' } });

    expect(switches.models).toEqual({ 'big-1': 'shown', secret: 'shown' });
    expect(rules(modelsShown([...models.slice(1, 3), models[4]!, models[5]!, model('own-1', { provider: 'acme' }), model('own-3', { provider: 'acme' })], { ...switches, models: { ...switches.models, 'own-3': 'shown' } }, 'newest', 'acme'))).toEqual([
      ['big-2', true, 'newest'],
      ['big-1', true, 'you'],
      ['secret', false, 'harness-hidden'],
      ['gem-4', true, 'provider'],
      ['own-1', false, 'provider'],
      ['own-3', true, 'you'],
    ]);
  });
});

describe('switchTarget', () => {
  const all = { model: true, effort: true, speed: true };
  const switchList = { models: [...list.models, model('mid-1', { isDefault: true, defaultEffort: 'high', speeds: ['standard', 'fast'], defaultSpeed: 'fast' })] };
  const running = { model: 'big-1', effort: 'high', speed: null };

  it('refuses a field the session cannot switch, and a switch of nothing', () => {
    expect(switchTarget({ speed: 'fast' }, running, { ...all, speed: false }, switchList, 'Acme')).toEqual({ error: 'Acme cannot switch speed in this session.' });
    expect(switchTarget({}, running, all, switchList, 'Acme')).toEqual({ error: 'Nothing to switch.' });
  });

  it("follows a family through its alias, and names the list's default model for the harness default", () => {
    expect(switchTarget({ model: { follow: 'big' } }, running, all, switchList, 'Acme')).toEqual({ model: { requested: { follow: 'big' }, id: 'big' } });
    expect(switchTarget({ model: 'default' }, running, all, switchList, 'Acme')).toEqual({ model: { requested: 'default', id: 'mid-1' } });
    expect(switchTarget({ model: 'default' }, running, all, { models: list.models }, 'Acme')).toEqual({ model: { requested: 'default', id: null } });
  });

  it('checks an effort and speed against the model they run on, and keeps a custom ID unchecked against its own entry', () => {
    expect(switchTarget({ effort: 'ultra' }, running, all, switchList, 'Acme')).toEqual({ error: 'big-1 takes no effort ultra.' });
    expect(switchTarget({ model: { id: 'big-2' }, speed: 'fast' }, running, all, switchList, 'Acme')).toEqual({ model: { requested: { id: 'big-2' }, id: 'big-2' }, speed: 'fast' });
    expect(switchTarget({ model: { id: 'custom-9' }, effort: 'low' }, running, all, switchList, 'Acme')).toMatchObject({ effort: 'low' });
    expect(switchTarget({ model: { id: 'custom-9' }, effort: 'ultra' }, running, all, switchList, 'Acme')).toEqual({ error: 'custom-9 takes no effort ultra.' });
    expect(switchTarget({ effort: 'ultra' }, running, all, null, 'Acme')).toEqual({ effort: 'ultra' });
  });

  it("names a model's own default effort and speed where the list gives one, else null", () => {
    expect(switchTarget({ model: { id: 'mid-1' }, effort: null, speed: null }, running, all, switchList, 'Acme')).toMatchObject({ effort: 'high', speed: 'fast' });
    expect(switchTarget({ effort: null }, running, all, switchList, 'Acme')).toEqual({ effort: null });
  });

  it('sets the running effort to the new model default when the new model does not take it', () => {
    expect(switchTarget({ model: { id: 'small-3' } }, running, all, switchList, 'Acme')).toEqual({ model: { requested: { id: 'small-3' }, id: 'small-3' }, effort: null });
    expect(switchTarget({ model: { id: 'big-2' } }, running, all, switchList, 'Acme')).toEqual({ model: { requested: { id: 'big-2' }, id: 'big-2' } });
  });
});
