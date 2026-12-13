import { describe, expect, it } from 'vitest';
import type { PageHeader, SourceGroup } from '@volant/shared/routes/listHeaderRoutes';
import type { PageAction } from '@volant/shared/routes/workItemActionRoutes';
import { startTargets, withStarts } from '../startTargets.js';
import type { ProjectEnvironment } from '../startTargets.js';
import { listRow, mainText, pageForm } from '../../test/pageFixtures.js';

const ELSEWHERE = { source: 'board', kind: 'github', sourceKey: '7', url: 'https://github.com/acme/app/issues/7', shown: 'dev:build' };
const github = (sources: SourceGroup['sources']): SourceGroup => ({ kind: 'github', enabled: true, title: 'GitHub', sources });
const header = (managedBy: string | null, sources: SourceGroup[] = [github([{ name: 'board', enabled: true, lookup: true }])]): PageHeader => ({ notices: [], sources, repos: [], schedules: [], autoStart: true, harnesses: [], project: { key: 'acme', name: 'ACME', managedBy } });
const environment = (id: string, patch: Partial<ProjectEnvironment> = {}): ProjectEnvironment => ({ address: `https://${id}.example.ts.net`, id, name: id, connected: true, capabilities: ['notice', 'start-elsewhere'], header: header('desk'), ...patch });
const row = (patch: Parameters<typeof listRow>[1] = {}) => listRow(1, { startElsewhere: ELSEWHERE, ...patch });
const guided: PageAction = { id: 'start-with-guidance', label: 'Start with guidance…', icon: 'comment', group: 'work', form: pageForm('Start with guidance', 'Start', { fields: [{ kind: 'choice', key: 'choice', label: 'Playbook', value: 'dev:build', values: ['dev:build', 'dev:fix'] }, mainText()] }) };
const start: PageAction = { id: 'start', label: 'Start', icon: 'play', group: 'main', form: null };

describe('where a row of the managing environment may start its ticket', () => {
  const desk = environment('desk');
  const laptop = environment('laptop');

  const at = (one: ProjectEnvironment, managing = false) => ({ address: one.address, id: one.id, name: one.name, managing });

  it('defaults to the managing environment, and to any connected environment that can start it where the ticket was last worked', () => {
    const tower = environment('tower');

    expect(startTargets(row(), 'desk', [desk, laptop, tower])).toEqual({ project: 'acme', default: at(desk, true), places: [at(desk, true), at(laptop), at(tower)], refused: [], only: null, choosing: [] });
    expect(startTargets(row({ workedIn: 'tower' }), 'desk', [desk, laptop, tower])?.default).toEqual(at(tower));
    expect(startTargets(row({ workedIn: 'laptop' }), 'desk', [desk, laptop])?.default.id).toBe('laptop');
    // Last worked in an environment that cannot take it now: the managing environment.
    expect(startTargets(row({ workedIn: 'laptop' }), 'desk', [desk, environment('laptop', { connected: false }), environment('tower')])?.default.id).toBe('desk');
    expect(startTargets(row({ workedIn: 'gone' }), 'desk', [desk, laptop])?.default.id).toBe('desk');
  });

  it('lists each other environment that cannot take the ticket with the first reason that applies', () => {
    const refused = (patch: Partial<ProjectEnvironment>) => startTargets(row(), 'desk', [desk, environment('laptop', patch)]);

    expect(refused({ connected: false })).toMatchObject({ places: [at(desk, true)], refused: [{ id: 'laptop', name: 'laptop', reason: 'Offline' }], only: null });
    expect(refused({ capabilities: ['notice'], connected: false })?.refused[0]?.reason).toBe('Offline');
    expect(refused({ capabilities: ['notice'] })?.refused[0]?.reason).toBe('Needs a newer Volant Code');
    expect(refused({ header: header('desk', [github([{ name: 'board', enabled: true }])]) })?.refused[0]?.reason).toBe('Cannot look up board tickets');
    // The same name under another kind, or another source of the kind, is not the row's source.
    expect(refused({ header: header('desk', [{ ...github([{ name: 'board', enabled: true, lookup: true }]), kind: 'zoho' }]) })?.refused[0]?.reason).toBe('Cannot look up board tickets');
    expect(refused({ header: header('desk', [github([{ name: 'other', enabled: true, lookup: true }])]) })?.refused[0]?.reason).toBe('Cannot look up board tickets');
  });

  it('names the environments that take a model choice with the start', () => {
    expect(startTargets(row(), 'desk', [desk, environment('laptop', { capabilities: ['notice', 'start-elsewhere', 'start-choice'] }), environment('tower')])?.choosing).toEqual(['laptop']);
  });

  it("keeps the ticket in its managing environment with the ticket's or the project's reason", () => {
    expect(startTargets(listRow(1, { onlyHere: 'It is snoozed' }), 'desk', [desk, laptop])).toMatchObject({ default: at(desk, true), places: [at(desk, true)], refused: [], only: 'It is snoozed' });
    expect(startTargets(listRow(1), 'desk', [desk, laptop])?.only).toBe('Its source cannot start it elsewhere');
    expect(startTargets(row(), 'desk', [desk, environment('laptop', { header: header(null) })])?.only).toBe('laptop does not name the managing environment');
    expect(startTargets(row(), 'desk', [environment('desk', { header: header(null) }), laptop])?.only).toBe('desk does not name the managing environment');
  });

  it('has no choice of place for a row that is not a work item of the managing environment, or a project in one environment', () => {
    expect(startTargets(row(), 'laptop', [desk, laptop])).toBeNull();
    expect(startTargets(row({ workItemId: null }), 'desk', [desk, laptop])).toBeNull();
    expect(startTargets(row(), 'desk', [desk])).toBeNull();
    expect(startTargets(row(), 'desk', [desk, environment('laptop', { header: header('laptop') })].map((one) => ({ ...one, header: header(null) })))).toBeNull();
  });

  it('adds no control for another place', () => {
    const actions = [start, guided];
    const shown = withStarts(row({ actions, workedIn: 'laptop' }), startTargets(row({ workedIn: 'laptop' }), 'desk', [desk, laptop]), null);

    expect([shown.startIn?.default.id, shown.actions]).toEqual(['laptop', actions]);
  });

  it('withholds every Start of a ticket whose start is out, and says where it went', () => {
    const choice = startTargets(row(), 'desk', [desk, laptop]);
    const out = withStarts(row({ actions: [start, guided, { id: 'snooze', label: 'Snooze…', icon: 'bell', group: 'state', form: null }], main: 'start' }), choice, 'laptop');

    expect([out.actions.map((one) => one.id), out.main, out.details.map((one) => [one.text, one.tone])]).toEqual([['start-with-guidance', 'snooze'], null, [['Starting in laptop…', 'dim']]]);
  });
});
