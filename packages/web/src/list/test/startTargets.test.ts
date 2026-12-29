import { describe, expect, it } from 'vitest';
import type { PageHeader, SourceGroup } from '@volant/shared/routes/listHeaderRoutes';
import type { PageAction } from '@volant/shared/routes/workItemActionRoutes';
import { startTargets, withStarts } from '../startTargets.js';
import type { ProjectEnvironment } from '../startTargets.js';
import { listRow, mainText, pageForm } from '../../test/pageFixtures.js';

const ELSEWHERE = { source: 'board', kind: 'github', sourceKey: '7', url: 'https://github.com/acme/app/issues/7', shown: 'dev:build' };
const github = (sources: SourceGroup['sources']): SourceGroup => ({ kind: 'github', enabled: true, title: 'GitHub', sources });
const header = (managedBy: string | null, sources: SourceGroup[] = [github([{ name: 'board', enabled: true, lookup: true }])]): PageHeader => ({ notices: [], sources, repos: [], autoStart: true, harnesses: [], project: { key: 'acme', name: 'ACME', managedBy } });
const environment = (id: string, patch: Partial<ProjectEnvironment> = {}): ProjectEnvironment => ({ address: `https://${id}.example.ts.net`, id, name: id, connected: true, capabilities: ['notice', 'start-ticket'], header: header('desk'), managedBy: 'desk', ...patch });
const row = (patch: Parameters<typeof listRow>[1] = {}) => listRow(1, { startElsewhere: ELSEWHERE, ...patch });
const guided: PageAction = { id: 'start-with-guidance', label: 'Start with guidance…', icon: 'comment', group: 'work', form: pageForm('Start with guidance', 'Start', { fields: [{ kind: 'choice', key: 'choice', label: 'Playbook', value: 'dev:build', values: ['dev:build', 'dev:fix'] }, mainText()] }) };
const start: PageAction = { id: 'start', label: 'Start', icon: 'play', group: 'main', form: null };

describe('where a row of the managing environment may start its ticket', () => {
  const desk = environment('desk');
  const laptop = environment('laptop');

  const at = (one: ProjectEnvironment, managing = false) => ({ address: one.address, id: one.id, name: one.name, managing });

  it('defaults to the managing environment, and to any connected environment that can start it where the ticket was last worked', () => {
    const tower = environment('tower');

    expect(startTargets(row(), 'desk', 'acme', [desk, laptop, tower])).toEqual({ project: 'acme', default: at(desk, true), places: [at(desk, true), at(laptop), at(tower)], refused: [], only: null });
    expect(startTargets(row({ workedIn: 'tower' }), 'desk', 'acme', [desk, laptop, tower])?.default).toEqual(at(tower));
    expect(startTargets(row({ workedIn: 'laptop' }), 'desk', 'acme', [desk, laptop])?.default.id).toBe('laptop');
    // Last worked in an environment that cannot take it now: the managing environment.
    expect(startTargets(row({ workedIn: 'laptop' }), 'desk', 'acme', [desk, environment('laptop', { connected: false }), environment('tower')])?.default.id).toBe('desk');
    expect(startTargets(row({ workedIn: 'gone' }), 'desk', 'acme', [desk, laptop])?.default.id).toBe('desk');
  });

  it('lists each other environment that cannot take the ticket with the first reason that applies', () => {
    const refused = (patch: Partial<ProjectEnvironment>) => startTargets(row(), 'desk', 'acme', [desk, environment('laptop', patch)]);

    expect(refused({ connected: false })).toMatchObject({ places: [at(desk, true)], refused: [{ id: 'laptop', name: 'laptop', reason: 'Offline' }], only: null });
    expect(refused({ capabilities: ['notice'], connected: false })?.refused[0]?.reason).toBe('Offline');
    expect(refused({ capabilities: ['notice'] })?.refused[0]?.reason).toBe('Needs a newer version of Volant Code');
    expect(refused({ capabilities: ['notice', 'start-elsewhere', 'start-choice'] })?.refused[0]?.reason).toBe('Needs a newer version of Volant Code');
    expect(refused({ header: header('desk', [github([{ name: 'board', enabled: true }])]) })?.refused[0]?.reason).toBe('Cannot look up board tickets');
    // The same name under another kind, or another source of the kind, is not the row's source.
    expect(refused({ header: header('desk', [{ ...github([{ name: 'board', enabled: true, lookup: true }]), kind: 'zoho' }]) })?.refused[0]?.reason).toBe('Cannot look up board tickets');
    expect(refused({ header: header('desk', [github([{ name: 'other', enabled: true, lookup: true }])]) })?.refused[0]?.reason).toBe('Cannot look up board tickets');
    // A source of that name and kind in another project of the destination's does not count.
    expect(refused({ header: header('desk', [github([{ name: 'board', enabled: true, lookup: true, project: 'contoso' }])]) })?.refused[0]?.reason).toBe('Cannot look up board tickets');
    expect(refused({ header: header('desk', [github([{ name: 'board', enabled: true, lookup: true, project: 'acme' }])]) })?.refused).toEqual([]);
  });

  it("keeps the ticket in its managing environment with the ticket's or the project's reason, which each other environment shows", () => {
    expect(startTargets(listRow(1, { onlyHere: 'The ticket is snoozed' }), 'desk', 'acme', [desk, laptop])).toMatchObject({ default: at(desk, true), places: [at(desk, true)], refused: [{ id: 'laptop', name: 'laptop', reason: 'The ticket is snoozed' }], only: 'The ticket is snoozed' });
    // The managing environment gives the prompt and triage, so it needs the capability too.
    expect(startTargets(row(), 'desk', 'acme', [environment('desk', { capabilities: ['notice', 'start-elsewhere'] }), laptop])?.only).toBe('desk needs a newer version of Volant Code');
    expect(startTargets(listRow(1), 'desk', 'acme', [desk, laptop])?.only).toBe('Volant Code cannot start work on this source\'s tickets in another environment');
    expect(startTargets(row(), 'desk', 'acme', [desk, environment('laptop', { managedBy: null })])?.only).toBe('The managing environment is not set to desk on laptop');
    expect(startTargets(row(), 'desk', 'acme', [environment('desk', { managedBy: null }), laptop])?.only).toBe('The managing environment is not set to desk on desk');
  });

  it('has no choice of place for a row that is not a work item of the managing environment, or a project in one environment', () => {
    expect(startTargets(row(), 'laptop', 'acme', [desk, laptop])).toBeNull();
    expect(startTargets(row({ workItemId: null }), 'desk', 'acme', [desk, laptop])).toBeNull();
    expect(startTargets(row(), 'desk', 'acme', [desk])).toBeNull();
    expect(startTargets(row(), 'desk', 'acme', [desk, environment('laptop', { managedBy: 'laptop' })].map((one) => ({ ...one, managedBy: null })))).toBeNull();
  });

  it('adds no control for another place', () => {
    const actions = [start, guided];
    const shown = withStarts(row({ actions, workedIn: 'laptop' }), startTargets(row({ workedIn: 'laptop' }), 'desk', 'acme', [desk, laptop]), null);

    expect([shown.startIn?.default.id, shown.actions]).toEqual(['laptop', actions]);
  });

  it('withholds every Start of a ticket whose start is out, and says where it went', () => {
    const choice = startTargets(row(), 'desk', 'acme', [desk, laptop]);
    const out = withStarts(row({ actions: [start, guided, { id: 'snooze', label: 'Snooze…', icon: 'bell', group: 'state', form: null }], main: 'start' }), choice, 'laptop');

    expect([out.actions.map((one) => one.id), out.main, out.details.map((one) => [one.text, one.tone])]).toEqual([['start-with-guidance', 'snooze'], null, [['Starting in laptop…', 'dim']]]);
  });
});
