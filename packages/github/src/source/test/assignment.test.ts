import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { readAssignment, ASSIGNMENT_QUERY } from '../assignment.js';
import { parseGithubConfig } from '../../config.js';
import type { Gh } from '../../gh.js';
import { GithubSource } from '../source.js';

const parsed = parseGithubConfig({ repo: 'acme/widgets', logins: ['work-login', 'work-ai-login'], project: { owner: 'acme', number: 3, statusField: 'Status' }, assignedStatuses: ['Dev'] });
if (parsed.value === null) throw new Error(`${parsed.issues[0]!.path} ${parsed.issues[0]!.text}`);
const config = parsed.value;
const event = (id: string, login = 'work-login', type = 'AssignedEvent') => ({ id, __typename: type, assignee: { login } });
const malformed = (...nodes: unknown[]) => nodes as ReturnType<typeof event>[];
function issue(events = [event('a1')], logins = ['work-login']) {
  return { id: 'I1', number: 7, title: 'Issue 7', url: 'https://github.com/acme/widgets/issues/7', state: 'OPEN', updatedAt: '2026-10-19T12:00:00Z',
    assignees: { nodes: logins.map((login) => ({ login })), pageInfo: { hasNextPage: false } },
    projectItems: { pageInfo: { hasNextPage: false }, nodes: [{ id: 'item-1', project: { number: 3, owner: { login: 'acme' } }, fieldValueByName: { name: 'Dev', updatedAt: '2026-10-18T09:00:00Z' } as { name: string; updatedAt?: string } }] },
    timelineItems: { pageInfo: { hasPreviousPage: false, startCursor: 'cursor' }, nodes: events } };
}
const WIDGETS_7 = { repo: 'acme/widgets', number: 7 };
const response = (value: unknown) => ({ json: { data: { repository: { issue: value } } } });

describe('operator assignment identity', () => {
  it('reads the recorded and scrubbed GitHub assignment response', async () => {
    const json: unknown = JSON.parse(readFileSync(new URL('./fixtures/assignment.json', import.meta.url), 'utf8'));
    expect(await readAssignment(config, vi.fn<Gh>().mockResolvedValue({ json }), WIDGETS_7)).toMatchObject({ assignmentKey: 'I1:event-1', assigned: true, ticket: { sourceKey: '7', open: true } });
  });
  it('uses event identity, independent of status, and answers null for an issue off the board unless the source reads a claimed ticket', async () => {
    const data = issue();
    const gh = vi.fn<Gh>().mockResolvedValue(response(data));
    const source = new GithubSource(config, gh);
    expect(await source.assignmentAt(data.url)).toMatchObject({ assignmentKey: 'I1:a1', assigned: true });
    data.projectItems.nodes[0]!.fieldValueByName = { name: 'Backlog' };
    expect(await source.assignmentAt(data.url)).toMatchObject({ assignmentKey: 'I1:a1', assigned: false });
    data.projectItems.nodes = [];
    expect(await source.assignmentAt(data.url)).toBeNull();
    expect(await source.assignmentAt(data.url, true)).toMatchObject({ assignmentKey: 'I1:a1', assigned: false });
    data.projectItems.nodes = issue().projectItems.nodes;
    data.timelineItems.nodes = [event('a1'), event('u1', 'work-login', 'UnassignedEvent'), event('a2')];
    expect(await source.assignmentAt(data.url)).toMatchObject({ assignmentKey: 'I1:a2' });
    expect(await source.assignmentAt('https://example.com/acme/widgets/issues/7')).toBeNull();
    expect(gh).toHaveBeenCalledTimes(5);
    expect(gh).toHaveBeenCalledWith(ASSIGNMENT_QUERY, { owner: 'acme', name: 'widgets', number: 7, status: 'Status' });
  });

  it("reads an issue in another repository there, keyed and referred to with its repository", async () => {
    const data = { ...issue(), url: 'https://github.com/acme/widgets-dashboard/issues/7' };
    const gh = vi.fn<Gh>().mockResolvedValue(response(data));

    expect(await new GithubSource(config, gh).assignmentAt('https://github.com/Acme/Widgets-Dashboard/issues/7')).toMatchObject({
      ticket: { sourceKey: 'acme/widgets-dashboard#7', ref: 'acme/widgets-dashboard#7', repo: 'acme/widgets-dashboard' },
    });
    expect(gh).toHaveBeenCalledWith(ASSIGNMENT_QUERY, { owner: 'acme', name: 'widgets-dashboard', number: 7, status: 'Status' });
  });

  it('walks all configured logins across pages to the continuous assignment start', async () => {
    const recent = issue([event('u1', 'work-login', 'UnassignedEvent'), event('a2')], ['work-login', 'work-ai-login']);
    recent.timelineItems.pageInfo.hasPreviousPage = true;
    const older = issue([event('start'), event('other', 'work-ai-login')], ['work-login', 'work-ai-login']);
    const gh = vi.fn<Gh>().mockResolvedValueOnce(response(recent)).mockResolvedValueOnce(response(older));
    expect(await readAssignment(config, gh, WIDGETS_7)).toMatchObject({ assignmentKey: 'I1:start' });
    expect(gh.mock.calls[1]?.[1]['before']).toBe('cursor');
  });

  it('reports actual unassignment', async () => {
    const gh = vi.fn<Gh>().mockResolvedValue(response(issue([], ['another-user'])));
    expect(await readAssignment(config, gh, WIDGETS_7)).toMatchObject({ assignmentKey: null, assigned: false });
  });

  describe('with requireAssignee off', () => {
    const statusOnly = { ...config, requireAssignee: false };

    it('reads the recorded and scrubbed response of an issue assigned by its status alone', async () => {
      const json: unknown = JSON.parse(readFileSync(new URL('./fixtures/status-assignment.json', import.meta.url), 'utf8'));
      expect(await readAssignment(statusOnly, vi.fn<Gh>().mockResolvedValue({ json }), WIDGETS_7)).toMatchObject({ assignmentKey: 'I_kwDODwFebM8AAAABnN2eLA:PVTI_lADNJr_NE13OFBPLMg:2026-12-10T17:48:52Z', assigned: true });
    });

    it('keys an assignment by its board item and when its status last changed, whoever is assigned, without walking the events', async () => {
      const data = issue([event('a1')], ['another-user']);
      data.timelineItems.pageInfo.hasPreviousPage = true;
      const gh = vi.fn<Gh>().mockResolvedValue(response(data));
      const source = new GithubSource(statusOnly, gh);
      expect(await source.assignmentAt(data.url)).toMatchObject({ assignmentKey: 'I1:item-1:2026-10-18T09:00:00Z', assigned: true });
      // A later read of an issue that stayed put gives the same key.
      expect(await source.assignmentAt(data.url)).toMatchObject({ assignmentKey: 'I1:item-1:2026-10-18T09:00:00Z' });
      expect(gh).toHaveBeenCalledTimes(2);
      // Another status has no assignment, and coming back to an assigned status starts a new one.
      data.projectItems.nodes[0]!.fieldValueByName = { name: 'Backlog', updatedAt: '2026-10-19T09:00:00Z' };
      expect(await source.assignmentAt(data.url)).toMatchObject({ assignmentKey: null, assigned: false });
      data.projectItems.nodes[0]!.fieldValueByName = { name: 'Dev', updatedAt: '2026-10-20T09:00:00Z' };
      expect(await source.assignmentAt(data.url)).toMatchObject({ assignmentKey: 'I1:item-1:2026-10-20T09:00:00Z', assigned: true });
      // Off the board, read as a claimed ticket is, it has none.
      data.projectItems.nodes = [];
      expect(await source.assignmentAt(data.url, true)).toMatchObject({ assignmentKey: null, assigned: false });
    });

    it('keys an issue by its board item alone while no status is configured, so a new item is a new assignment', async () => {
      const data = issue([], []);
      data.projectItems.nodes[0]!.fieldValueByName = null as unknown as { name: string };
      const gh = vi.fn<Gh>().mockResolvedValue(response(data));
      const anyStatus = { ...statusOnly, assignedStatuses: [] };
      expect(await readAssignment(anyStatus, gh, WIDGETS_7)).toMatchObject({ assignmentKey: 'I1:item-1', assigned: true });
      data.projectItems.nodes[0]!.fieldValueByName = { name: 'Backlog', updatedAt: '2026-10-19T09:00:00Z' };
      expect(await readAssignment(anyStatus, gh, WIDGETS_7)).toMatchObject({ assignmentKey: 'I1:item-1' });
      data.projectItems.nodes[0]!.id = 'item-2';
      expect(await readAssignment(anyStatus, gh, WIDGETS_7)).toMatchObject({ assignmentKey: 'I1:item-2' });
    });

    it('keeps the key of a closed issue, which is not open, as with an assignee', async () => {
      const gh = vi.fn<Gh>().mockResolvedValue(response({ ...issue(), state: 'CLOSED' }));
      expect(await readAssignment(statusOnly, gh, WIDGETS_7)).toMatchObject({ assignmentKey: 'I1:item-1:2026-10-18T09:00:00Z', assigned: false, ticket: { open: false } });
    });

    it('fails a read whose board item lacks its ID, or whose assigned status lacks when it changed', async () => {
      const noId = issue();
      delete (noId.projectItems.nodes[0] as { id?: string }).id;
      expect(await readAssignment(statusOnly, vi.fn<Gh>().mockResolvedValue(response(noId)), WIDGETS_7)).toEqual({ error: 'GitHub returned the board item of #7 without its ID.' });
      const noTime = issue();
      noTime.projectItems.nodes[0]!.fieldValueByName = { name: 'Dev' };
      expect(await readAssignment(statusOnly, vi.fn<Gh>().mockResolvedValue(response(noTime)), WIDGETS_7)).toEqual({ error: 'GitHub returned the status of #7 without when it changed.' });
      // With an assignee required, neither is read.
      expect(await readAssignment(config, vi.fn<Gh>().mockResolvedValue(response(noId)), WIDGETS_7)).toMatchObject({ assignmentKey: 'I1:a1' });
    });
  });

  it('reads an issue in any status, or none, as assigned while no status is configured, but not one off the board', async () => {
    const data = issue();
    data.projectItems.nodes[0]!.fieldValueByName = null as unknown as { name: string };
    const gh = vi.fn<Gh>().mockResolvedValue(response(data));
    expect(await readAssignment(config, gh, WIDGETS_7)).toMatchObject({ assigned: false });
    expect(await readAssignment({ ...config, assignedStatuses: [] }, gh, WIDGETS_7)).toMatchObject({ assigned: true });
    data.projectItems.nodes = [];
    expect(await readAssignment({ ...config, assignedStatuses: [] }, gh, WIDGETS_7)).toMatchObject({ assigned: false });
  });

  it('reads a closed issue as unassigned and not open, unless includeClosed is on', async () => {
    const gh = vi.fn<Gh>().mockResolvedValue(response({ ...issue(), state: 'CLOSED' }));
    expect(await readAssignment(config, gh, WIDGETS_7)).toMatchObject({ assignmentKey: 'I1:a1', assigned: false, ticket: { open: false } });
    expect(await readAssignment({ ...config, includeClosed: true }, gh, WIDGETS_7)).toMatchObject({ assignmentKey: 'I1:a1', assigned: true, ticket: { open: true } });
  });

  it('refuses incomplete history and an assignment changed during pagination', async () => {
    const recent = issue([event('foreign', 'someone')]);
    recent.timelineItems.pageInfo.hasPreviousPage = true;
    const gh = vi.fn<Gh>().mockResolvedValue(response(recent));
    expect(await readAssignment({ ...config, maxPages: 1 }, gh, WIDGETS_7)).toHaveProperty('error');
    const changed = issue();
    changed.updatedAt = '2026-10-19T12:00:01Z';
    gh.mockReset().mockResolvedValueOnce(response(recent)).mockResolvedValueOnce(response(changed));
    expect(await readAssignment(config, gh, WIDGETS_7)).toEqual({ error: 'The assignment changed while #7 was read. Retry.' });
  });

  it.each([null, {}, { ...issue(), assignees: { ...issue().assignees, pageInfo: { hasNextPage: true } } }, { ...issue(), projectItems: { ...issue().projectItems, pageInfo: { hasNextPage: true } } }, issue([{ ...event('a1'), __typename: 'Unknown' }]), issue([])])('refuses malformed or incomplete data %#', async (data) => {
    expect(await readAssignment(config, vi.fn<Gh>().mockResolvedValue(response(data)), WIDGETS_7)).toHaveProperty('error');
  });

  it('fails a read whose assignee or assignment event is malformed, naming it, and reads an assignee that is neither a user nor a bot as no login', async () => {
    const read = (data: unknown) => readAssignment(config, vi.fn<Gh>().mockResolvedValue(response(data)), WIDGETS_7);
    const events = (pageInfo: unknown, nodes: unknown[]) => ({ ...issue(), timelineItems: { pageInfo, nodes } });

    expect(await read({ ...issue(), assignees: { nodes: [{}], pageInfo: { hasNextPage: false } } })).toEqual({ error: 'GitHub returned an assignee of #7 without its login.' });
    expect(await read(issue(malformed({ ...event('a1'), assignee: 'work-login' })))).toEqual({ error: 'GitHub returned an assignment event of #7 without its type, ID or assignee.' });
    expect(await read(events(null, [event('a1')]))).toEqual({ error: 'GitHub returned the assignment events of #7 without their page state.' });
    expect(await read({ ...issue(), assignees: { nodes: [{ login: 'work-login' }] } })).toEqual({ error: 'GitHub returned the assignees of #7 without their page state.' });
    expect(await read(events({ hasPreviousPage: false, startCursor: null }, undefined as unknown as unknown[]))).toEqual({ error: 'GitHub returned the assignment events of #7 without their list.' });
    expect(await read(issue(malformed(event('a1'), { ...event('b1'), assignee: {} }, { ...event('b2'), assignee: null })))).toMatchObject({ assignmentKey: 'I1:a1' });
  });

  it('fails a confirming read whose assignee is malformed, naming it', async () => {
    const gh = vi.fn<Gh>().mockResolvedValueOnce({ json: { data: { repositoryOwner: { projectV2: { field: { __typename: 'ProjectV2SingleSelectField' } } } } } }).mockResolvedValueOnce({ json: { data: { search: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } } }).mockResolvedValueOnce(response({ ...issue(), assignees: { nodes: [{ login: 7 }], pageInfo: { hasNextPage: false } } }));
    const stored = { id: 1, project: 'p', source: 'github', sourceKey: '7', ref: '#7', number: '7', repo: 'acme/widgets', sourceId: null, title: 'Issue 7', url: 'https://github.com/acme/widgets/issues/7', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '', adhocKey: null, blockers: [] };

    expect(await new GithubSource(config, gh).poll([stored])).toEqual({ error: 'Could not confirm that #7 left the assigned state: GitHub returned an assignee of #7 without its login.' });

    // The confirming read does not walk the events, but a malformed one still fails it.
    gh.mockResolvedValueOnce({ json: { data: { repositoryOwner: { projectV2: { field: { __typename: 'ProjectV2SingleSelectField' } } } } } }).mockResolvedValueOnce({ json: { data: { search: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } } }).mockResolvedValueOnce(response(issue(malformed({ ...event('a1'), id: 7 }))));
    expect(await new GithubSource(config, gh).poll([stored])).toEqual({ error: 'Could not confirm that #7 left the assigned state: GitHub returned an assignment event of #7 without its type, ID or assignee.' });
  });

  it('returns read failures without an assignment decision', async () => {
    expect(await readAssignment(config, vi.fn<Gh>().mockResolvedValue({ error: 'offline' }), WIDGETS_7)).toEqual({ error: 'offline' });
  });
});

describe('the ticket lookup', () => {
  const SINGLE_SELECT = { json: { data: { repositoryOwner: { projectV2: { field: { __typename: 'ProjectV2SingleSelectField' } } } } } };
  const blocker = { number: 12, title: 'Blocker 12', url: 'https://github.com/acme/widgets/issues/12', state: 'OPEN', repository: { nameWithOwner: 'acme/widgets' } };
  const withBlockers = (data: ReturnType<typeof issue>, nodes: unknown[] = [blocker]) => ({ ...data, blockedBy: { nodes } });
  const lookup = (configured: typeof config, ...reads: unknown[]) => {
    const gh = vi.fn<Gh>();
    for (const read of [SINGLE_SELECT, ...reads]) gh.mockResolvedValueOnce(read as Awaited<ReturnType<Gh>>);
    return { gh, source: new GithubSource(configured, gh) };
  };
  const URL_7 = 'https://github.com/acme/widgets/issues/7';

  it('reads one issue as a poll would, with its open blockers and its assignment key', async () => {
    const { gh, source } = lookup({ ...config, waitForBlockers: true }, response(withBlockers(issue(), [blocker, { ...blocker, number: 13, state: 'CLOSED' }, null])));

    expect(await source.lookup(URL_7)).toEqual({
      ticket: { sourceKey: '7', ref: '#7', number: '7', repo: 'acme/widgets', sourceId: null, title: 'Issue 7', url: URL_7, assigned: true, pool: false, sortAt: null, enteredAt: null, blockers: [{ url: blocker.url, ref: '#12', title: 'Blocker 12' }], keyed: true },
      assignmentKey: 'I1:a1',
    });
    expect(gh).toHaveBeenCalledTimes(2);
    expect(ASSIGNMENT_QUERY).toContain('blockedBy(first:50)');
    // Blockers count only while waitForBlockers is on, as in a poll.
    expect(await lookup(config, response(withBlockers(issue()))).source.lookup(URL_7)).toMatchObject({ ticket: { blockers: [] } });
  });

  it('answers not assigned for another status, a closed issue, one off the board or without an operator assignee, and missing for no issue', async () => {
    const other = withBlockers(issue());
    other.projectItems.nodes[0]!.fieldValueByName = { name: 'Backlog' };
    expect(await lookup(config, response(other)).source.lookup(URL_7)).toMatchObject({ ticket: { assigned: false }, assignmentKey: 'I1:a1' });
    expect(await lookup(config, response({ ...withBlockers(issue()), state: 'CLOSED' })).source.lookup(URL_7)).toMatchObject({ ticket: { assigned: false } });
    const off = withBlockers(issue());
    off.projectItems.nodes = [];
    expect(await lookup(config, response(off)).source.lookup(URL_7)).toMatchObject({ ticket: { assigned: false } });
    expect(await lookup(config, response(withBlockers(issue([], [])))).source.lookup(URL_7)).toMatchObject({ ticket: { assigned: false, keyed: false }, assignmentKey: null });
    expect(await lookup(config, response(null)).source.lookup(URL_7)).toEqual({ missing: true });
    expect(await lookup(config, { error: 'gh: Could not resolve to an Issue with the number of 7.' }).source.lookup(URL_7)).toEqual({ missing: true });
  });

  it('with requireAssignee off, an issue in an assigned status with no operator assignee is assigned, keyed by its status', async () => {
    expect(await lookup({ ...config, requireAssignee: false }, response(withBlockers(issue([], ['someone'])))).source.lookup(URL_7)).toMatchObject({ ticket: { assigned: true, keyed: true }, assignmentKey: 'I1:item-1:2026-10-18T09:00:00Z' });
    const other = withBlockers(issue([], ['someone']));
    other.projectItems.nodes[0]!.fieldValueByName = { name: 'Backlog', updatedAt: '2026-10-19T09:00:00Z' };
    expect(await lookup({ ...config, requireAssignee: false }, response(other)).source.lookup(URL_7)).toMatchObject({ ticket: { assigned: false, keyed: false }, assignmentKey: null });
  });

  it('fails on a status field the project lacks, a failed or malformed read, and is null for another URL', async () => {
    const missingField = vi.fn<Gh>().mockResolvedValueOnce({ error: 'gh: Could not resolve to a ProjectV2FieldConfiguration with the name Status.' });
    expect(await new GithubSource(config, missingField).lookup(URL_7)).toEqual({ error: 'Project acme/3 has no field named "Status". Set "Status field" (sources.github.project.statusField).' });
    expect(await lookup(config, { error: 'GitHub is not reachable.' }).source.lookup(URL_7)).toEqual({ error: 'GitHub is not reachable.' });
    expect(await lookup(config, response(issue())).source.lookup(URL_7)).toEqual({ error: 'GitHub returned the blockers of #7 without their number, title, link, state or repository.' });
    expect(await lookup(config, response(withBlockers(issue(), [{ number: 1 }]))).source.lookup(URL_7)).toMatchObject({ error: expect.stringContaining('blockers of #7') });
    expect(await new GithubSource(config, vi.fn<Gh>()).lookup('https://example.com/acme/widgets/issues/7')).toBeNull();
  });
});
