import { describe, expect, it } from 'vitest';
import type { HarnessModel } from '@volant/shared/models';
import { familyNewest, launchedId, modelsShown, offeredEfforts, olderModel, resolveChoice, shownSwitches, switchTarget } from '../models.js';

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

  it('refuses a start no layer names a model for, saying whether the list was read, and keeps a custom ID', () => {
    expect(resolveChoice('acme', [null, undefined, { effort: 'high' }], list)).toEqual({ error: 'No model is chosen. Choose a model in Settings › Models and harnesses, then retry.' });
    expect(resolveChoice('acme', [{}], null)).toEqual({ error: 'No model is chosen, and the harness has not listed its models yet. Retry, or choose a model in Settings › Models and harnesses.' });
    expect(resolveChoice('acme', [{ model: { id: 'custom-9' }, effort: 'high' }], list)).toMatchObject({ launched: 'custom-9', effort: 'high' });
    expect(resolveChoice('acme', [{ model: { id: 'custom-9' }, effort: 'ultra' }], list)).toMatchObject({ effort: null });
  });

  it('drops an effort the model does not take, and keeps an explicit standard speed', () => {
    expect(resolveChoice('acme', [{ model: { id: 'small-3' }, effort: 'high' }], list)).toMatchObject({ effort: null });
    expect(resolveChoice('acme', [{ model: { id: 'big-2' }, speed: 'fast' }], list)).toMatchObject({ speed: 'fast' });
    expect(resolveChoice('acme', [{ model: { id: 'big-2' }, speed: 'standard' }], list)).toMatchObject({ speed: 'standard' });
    expect(resolveChoice('acme', [{ model: { id: 'big-1' }, speed: 'fast' }], list)).toMatchObject({ speed: null });
  });

  it("launches a followed family's newest listed ID, never its alias, as a pinned alias does, and refuses a family the list lacks", () => {
    expect(resolveChoice('acme', [{ model: { follow: 'big' } }], list)).toMatchObject({ requested: { follow: 'big' }, launched: 'big-2' });
    expect(resolveChoice('acme', [{ model: { id: 'big' } }], list)).toMatchObject({ requested: { id: 'big' }, launched: 'big-2' });
    expect(launchedId({ follow: 'small' }, list.models)).toBe('small-3');
    expect(launchedId({ follow: 'none' }, list.models)).toBeNull();
    expect(resolveChoice('acme', [{ model: { follow: 'none' } }], list)).toEqual({ error: 'No listed model is the newest none. Choose another model, then retry.' });
    expect(resolveChoice('acme', [{ model: { follow: 'big' } }], null)).toEqual({ error: 'No listed model is the newest big. Choose another model, then retry.' });
    // With no list read yet, a pinned ID's effort and speed are kept unchecked.
    expect(resolveChoice('acme', [{ model: { id: 'big-1' }, effort: 'ultra', speed: 'fast' }], null)).toMatchObject({ effort: 'ultra', speed: 'fast' });
    expect(resolveChoice('acme', [{ model: { follow: 'big' }, speed: 'fast' }], list)).toMatchObject({ speed: 'fast' });
  });

  it("falls to the model's listed effort and speed where none chosen applies, and passes none where it takes none", () => {
    const listed = { models: [model('a', { efforts: ['low', 'medium'], defaultEffort: 'medium', speeds: ['standard', 'fast'] }), model('b', { efforts: ['high'], speeds: ['standard', 'fast'], defaultSpeed: 'fast' }), model('c', { efforts: [] })] };

    expect(resolveChoice('acme', [{ model: { id: 'a' } }], listed)).toMatchObject({ effort: 'medium', speed: 'standard' });
    expect(resolveChoice('acme', [{ model: { id: 'a' }, effort: 'high' }], listed)).toMatchObject({ effort: 'medium' });
    expect(resolveChoice('acme', [{ model: { id: 'a' }, effort: 'low' }], listed)).toMatchObject({ effort: 'low' });
    expect(resolveChoice('acme', [{ model: { id: 'b' } }], listed)).toMatchObject({ effort: null, speed: 'fast' });
    expect(resolveChoice('acme', [{ model: { id: 'c' }, effort: 'low', speed: 'fast' }], listed)).toMatchObject({ effort: null, speed: null });
  });
});

describe('offeredEfforts', () => {
  const scale = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'turbo'];

  it('offers Low, Medium and High in the listed order, and the levels above High only with extreme effort levels shown', () => {
    expect(offeredEfforts(scale, false, 'medium')).toEqual(['low', 'medium', 'high']);
    expect(offeredEfforts(scale, true, 'medium')).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(offeredEfforts(['high', 'low'], false, 'low')).toEqual(['high', 'low']);
  });

  it('keeps a hidden level the field runs at, in its listed place, and offers nothing else of a model listing only hidden levels', () => {
    expect(offeredEfforts(scale, false, 'max')).toEqual(['low', 'medium', 'high', 'max']);
    expect(offeredEfforts(scale, false, 'minimal')).toEqual(['minimal', 'low', 'medium', 'high']);
    expect(offeredEfforts(['xhigh', 'max'], false, 'max')).toEqual(['max']);
    expect(offeredEfforts(['turbo'], true, null)).toEqual([]);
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
    model('opus-5', { provider: 'anthropic', via: 'sign-in', family: 'opus' }),
    model('plain-1', { provider: 'other', via: null, family: 'plain' }),
  ];
  const rules = (shown: ReturnType<typeof modelsShown>) => shown.map((one) => [one.id, one.shown, one.rule]);

  it('applies eligibility, then the family newest, hiding other companies through an endpoint or the harness’s sign-in', () => {
    expect(rules(modelsShown(models, shownSwitches({}), 'acme'))).toEqual([
      ['alias', false, 'alias'],
      ['big-2', true, 'newest'],
      ['big-1', false, 'older'],
      ['image', false, 'not-coding'],
      ['secret', false, 'harness-hidden'],
      ['gem-4', false, 'endpoint'],
      ['own-2', true, 'newest'],
      ['opus-5', false, 'other-company'],
      // A model whose harness does not say how it is served is not hidden for its company.
      ['plain-1', true, 'newest'],
    ]);
  });

  it('keeps the family newest whatever a switch on one generation says, so no older one counts as newest', () => {
    const family = [model('big-2', { family: 'big' }), model('big-1', { family: 'big' })];

    expect(rules(modelsShown(family, shownSwitches({ models: { 'big-2': 'hidden' } }), undefined))).toEqual([
      ['big-2', false, 'you'],
      ['big-1', false, 'older'],
    ]);
    expect(rules(modelsShown(family, shownSwitches({ models: { 'big-2': 'shown' } }), undefined))).toEqual([
      ['big-2', true, 'you'],
      ['big-1', false, 'older'],
    ]);
    // A newest the harness hides leaves the next generation the newest that can show.
    expect(rules(modelsShown([model('big-3', { family: 'big', hidden: true }), ...family], shownSwitches({}), undefined)).slice(1)).toEqual([
      ['big-2', true, 'newest'],
      ['big-1', false, 'older'],
    ]);
  });

  it('lets a model switch win over its provider switch, and neither over eligibility', () => {
    const switches = shownSwitches({ models: { 'big-1': 'shown', secret: 'shown', bad: 'maybe' }, providers: { google: 'shown', acme: 'hidden' } });

    expect(switches.models).toEqual({ 'big-1': 'shown', secret: 'shown' });
    expect(rules(modelsShown([...models.slice(1, 3), models[4]!, models[5]!, model('own-1', { provider: 'acme' }), model('own-3', { provider: 'acme' })], { ...switches, models: { ...switches.models, 'own-3': 'shown' } }, 'acme'))).toEqual([
      ['big-2', true, 'newest'],
      ['big-1', true, 'you'],
      ['secret', false, 'harness-hidden'],
      ['gem-4', true, 'provider'],
      ['own-1', false, 'provider'],
      ['own-3', true, 'you'],
    ]);
  });
});

describe('olderModel', () => {
  it("hides a listed codename in no family and from no known provider, as an older generation, but not the harness's default", () => {
    const models = [model('big-2', { family: 'big' }), model('big-1', { family: 'big' }), model('paper-volcano-eap'), model('marked', { isDefault: true }), model('local', { via: 'endpoint' }), model('placed', { provider: 'acme' })];
    const newest = familyNewest(models);

    expect(models.map((one) => [one.id, olderModel(one, newest)])).toEqual([['big-2', false], ['big-1', true], ['paper-volcano-eap', true], ['marked', false], ['local', true], ['placed', false]]);
    expect(modelsShown([model('paper-volcano-eap')], shownSwitches({ models: { 'paper-volcano-eap': 'shown' } }), undefined)[0]).toMatchObject({ shown: true, rule: 'you' });
    expect(modelsShown([model('paper-volcano-eap')], shownSwitches({}), undefined)[0]).toMatchObject({ shown: false, rule: 'older' });
    // A harness that does not say whether its sign-in or an endpoint serves it, as Codex without modelProvider/list, hides it too.
    expect(olderModel(model('paper-volcano-eap', { via: null }), newest)).toBe(true);
    // Codex signed in through a local proxy set as its openai_base_url lists the sign-in's codenames as through an endpoint.
    expect(modelsShown([model('paper-volcano-eap', { via: 'endpoint' })], shownSwitches({}), undefined)[0]).toMatchObject({ shown: false, rule: 'older' });
  });
});

describe('switchTarget', () => {
  const all = { model: true, effort: true, speed: true };
  const switchList = { models: [...list.models, model('mid-1', { isDefault: true, defaultEffort: 'high', speeds: ['standard', 'fast'], defaultSpeed: 'fast' })] };
  const running = { model: 'big-1', effort: 'high', speed: null };

  it('refuses a field the session cannot switch only where it differs from what runs, and switches nothing for an empty ask', () => {
    expect(switchTarget({ speed: 'fast' }, running, { ...all, speed: false }, switchList, 'Acme')).toEqual({ error: 'Acme cannot switch speed in this session.' });
    expect(switchTarget({ model: { id: 'big-1' }, effort: 'high', speed: null }, running, { model: false, effort: true, speed: false }, switchList, 'Acme')).toEqual({});
    expect(switchTarget({}, running, all, switchList, 'Acme')).toEqual({});
  });

  it('switches a followed family to its newest listed ID, and refuses a family the list lacks', () => {
    expect(switchTarget({ model: { follow: 'big' } }, running, all, switchList, 'Acme')).toEqual({ model: { requested: { follow: 'big' }, id: 'big-2' }, speed: 'standard' });
    expect(switchTarget({ model: { follow: 'none' } }, running, all, switchList, 'Acme')).toEqual({ error: 'No listed model is the newest none. Choose another model, then retry.' });
  });

  it('checks an effort and speed against the model they run on, and keeps a custom ID unchecked against its own entry', () => {
    expect(switchTarget({ effort: 'ultra' }, running, all, switchList, 'Acme')).toEqual({ error: 'big-1 does not support effort ultra.' });
    expect(switchTarget({ model: { id: 'big-2' }, speed: 'fast' }, running, all, switchList, 'Acme')).toEqual({ model: { requested: { id: 'big-2' }, id: 'big-2' }, speed: 'fast' });
    expect(switchTarget({ model: { id: 'custom-9' }, effort: 'low' }, running, all, switchList, 'Acme')).toMatchObject({ effort: 'low' });
    expect(switchTarget({ model: { id: 'custom-9' }, effort: 'ultra' }, running, all, switchList, 'Acme')).toEqual({ error: 'custom-9 does not support effort ultra.' });
    expect(switchTarget({ effort: 'ultra' }, running, all, null, 'Acme')).toEqual({ effort: 'ultra' });
  });

  it("names a model's listed effort and speed for a null one where the list gives one, else null", () => {
    expect(switchTarget({ model: { id: 'mid-1' }, effort: null, speed: null }, running, all, switchList, 'Acme')).toMatchObject({ effort: 'high', speed: 'fast' });
    expect(switchTarget({ effort: null }, running, all, switchList, 'Acme')).toEqual({ effort: null });
  });

  it('changes nothing for a pick of what runs, under any ref', () => {
    expect(switchTarget({ model: { id: running.model! }, ...(running.effort === null ? {} : { effort: running.effort }) }, running, all, switchList, 'Acme')).toEqual({});
  });

  it("gives a model switched to from one with no effort its listed effort and speed, as from Haiku to Opus", () => {
    expect(switchTarget({ model: { id: 'mid-1' } }, { model: 'small-3', effort: null, speed: null }, all, switchList, 'Acme')).toEqual({ model: { requested: { id: 'mid-1' }, id: 'mid-1' }, effort: 'high', speed: 'fast' });
    // A model that lists none gets nothing for it.
    expect(switchTarget({ model: { id: 'big-1' } }, { model: 'small-3', effort: null, speed: null }, all, switchList, 'Acme')).toEqual({ model: { requested: { id: 'big-1' }, id: 'big-1' } });
  });

  it('sets the running effort to the new model default when the new model does not take it', () => {
    expect(switchTarget({ model: { id: 'small-3' } }, running, all, switchList, 'Acme')).toEqual({ model: { requested: { id: 'small-3' }, id: 'small-3' }, effort: null });
    expect(switchTarget({ model: { id: 'big-2' } }, running, all, switchList, 'Acme')).toEqual({ model: { requested: { id: 'big-2' }, id: 'big-2' }, speed: 'standard' });
  });
});
