import { describe, expect, it } from 'vitest';
import type { PageHeader, SourceGroup } from '@volant/shared/routes/listHeaderRoutes';
import type { PageAction } from '@volant/shared/routes/workItemActionRoutes';
import { placeOf, startTargets, withStarts } from '../startTargets.js';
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

  it('defaults to the managing environment and offers each connected environment that can start it there', () => {
    const tower = environment('tower');

    expect(startTargets(row(), 'desk', [desk, laptop, tower])).toEqual({
      project: 'acme',
      default: { address: desk.address, id: 'desk', name: 'desk', managing: true },
      others: [
        { address: laptop.address, id: 'laptop', name: 'laptop', managing: false },
        { address: tower.address, id: 'tower', name: 'tower', managing: false },
      ],
    });
  });

  it('defaults to where the ticket was last worked, and then offers the managing environment in the menu', () => {
    const choice = startTargets(row({ workedIn: 'laptop' }), 'desk', [desk, laptop]);

    expect(choice?.default.id).toBe('laptop');
    expect(choice?.others.map((one) => [one.id, one.managing])).toEqual([['desk', true]]);
    // Last worked in an environment that cannot take it now: the managing environment.
    expect(startTargets(row({ workedIn: 'laptop' }), 'desk', [desk, environment('laptop', { connected: false }), environment('tower')])?.default.id).toBe('desk');
    expect(startTargets(row({ workedIn: 'gone' }), 'desk', [desk, laptop])?.default.id).toBe('desk');
  });

  it('offers no other environment that lacks start-elsewhere, the source with its lookup, or a connection', () => {
    const without = (patch: Partial<ProjectEnvironment>) => startTargets(row(), 'desk', [desk, environment('laptop', patch)]);

    expect(without({ capabilities: ['notice'] })).toBeNull();
    expect(without({ connected: false })).toBeNull();
    expect(without({ header: header('desk', [github([{ name: 'board', enabled: true }])]) })).toBeNull();
    // The same name under another kind, or another source of the kind, is not the row's source.
    expect(without({ header: header('desk', [{ ...github([{ name: 'board', enabled: true, lookup: true }]), kind: 'zoho' }]) })).toBeNull();
    expect(without({ header: header('desk', [github([{ name: 'other', enabled: true, lookup: true }])]) })).toBeNull();
  });

  it('needs every environment to name the managing environment explicitly, and the row to be its own', () => {
    expect(startTargets(row(), 'desk', [environment('desk', { header: header(null) }), laptop])).toBeNull();
    expect(startTargets(row(), 'desk', [desk, environment('laptop', { header: header(null) })])).toBeNull();
    expect(startTargets(row(), 'desk', [desk, environment('laptop', { header: header('laptop') })])).toBeNull();
    expect(startTargets(row(), 'laptop', [desk, laptop])).toBeNull();
    // A row the managing environment did not mark, and a pool ticket's.
    expect(startTargets(listRow(1), 'desk', [desk, laptop])).toBeNull();
    expect(startTargets(row({ workItemId: null }), 'desk', [desk, laptop])).toBeNull();
  });

  it("names Start's place in its tooltip, sends Start with guidance… there, and adds Start in <machine>… for each other place", () => {
    const actions = [start, guided];
    const shown = withStarts(row({ actions, workedIn: 'laptop' }), startTargets(row({ workedIn: 'laptop' }), 'desk', [desk, laptop]), null);

    expect(shown.startTitle).toBe('Starts in laptop');
    expect(shown.actions.map((one) => [one.id, one.label])).toEqual([
      ['start', 'Start'],
      ['start-in:laptop', 'Start with guidance…'],
      ['start-in:desk', 'Start in desk…'],
    ]);
    // Another environment's form leaves the playbook to its triage unless one is chosen; the managing environment's is its own.
    expect(shown.actions[1]!.form?.fields[0]).toEqual({ kind: 'choice', key: 'choice', label: 'Playbook', value: 'Chosen by triage in laptop', values: ['Chosen by triage in laptop', 'dev:build', 'dev:fix'] });
    expect(shown.actions[2]!.form?.fields).toEqual(guided.form!.fields);
    expect(placeOf(shown.startIn, 'start')?.id).toBe('laptop');
    expect(placeOf(shown.startIn, 'start-in:desk')?.managing).toBe(true);
    expect(placeOf(shown.startIn, 'start-in:tower')).toBeNull();

    const atDesk = withStarts(row({ actions }), startTargets(row(), 'desk', [desk, laptop]), null);

    expect(atDesk.actions.map((one) => one.id)).toEqual(['start', 'start-with-guidance', 'start-in:laptop']);
    expect(atDesk.startTitle).toBe('Starts in desk');
  });

  it('withholds every Start of a ticket whose start is pending, and says where it went', () => {
    const choice = startTargets(row(), 'desk', [desk, laptop]);
    const pending = withStarts(row({ actions: [start, guided, { id: 'snooze', label: 'Snooze…', icon: 'bell', group: 'state', form: null }], main: 'start' }), choice, { machine: 'laptop', unknown: true });

    expect([pending.actions.map((one) => one.id), pending.main, pending.details.map((one) => [one.text, one.tone])]).toEqual([['snooze'], null, [['Start in laptop: outcome unknown; asking again.', 'warning']]]);
    expect(withStarts(row({ actions: [start] }), null, { machine: 'laptop', unknown: false }).details.map((one) => one.text)).toEqual(['Starting in laptop…']);
  });
});
