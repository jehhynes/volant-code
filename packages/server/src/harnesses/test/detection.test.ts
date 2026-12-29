import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Detection, HarnessDeclaration, HarnessProgram, HarnessValues } from '@volant/domain/contract/harness';
import type { ProgramLookup, ProgramQuery } from '@volant/core/program';
import { HARNESS_STATUS } from '@volant/shared/routes/harnessRoutes';
import type { HarnessStates } from '@volant/shared/routes/harnessRoutes';
import { declared } from '../../routes/test/declared.js';
import { HarnessDetection, MODELS_MS, harnessStatusRoutes } from '../detection.js';
import type { DetectionDeps } from '../detection.js';
import type { HarnessModel, HarnessModels } from '@volant/shared/models';

const ACME_PATH = '/opt/acme/bin/acme';
const BETA_PATH = '/opt/beta/bin/beta';

type DetectAnswer = Detection | { error: string };

/** A promise the test settles. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => ((resolve = yes), (reject = no)));

  return { promise, resolve, reject };
}

/**
 * Two harnesses, Acme and Beta, whose lookups find each on PATH, or at its override, and whose `detect` answers as `answers` holds for it, or
 * waits on a promise the test settles when `answers` holds one.
 */
function setup(models?: DetectionDeps['models'], listed?: DetectionDeps['listed']) {
  const values = new Map<string, HarnessValues>([
    ['acme', { enabled: true, path: '' }],
    ['beta', { enabled: true, path: '' }],
  ]);
  const answers = new Map<string, DetectAnswer | Promise<DetectAnswer>>([
    ['acme', { version: '2.0.0', signedIn: true, method: 'Acme plan' }],
    ['beta', { version: '1.0.0', signedIn: true }],
  ]);
  const lookups = new Map<string, ProgramLookup>();
  let now = 1_000;
  const detectOf = (id: string) => vi.fn<HarnessProgram['detect']>(async () => answers.get(id)!);
  const program = (id: string, name: string, minVersion: string): HarnessProgram => ({ name, command: id, candidates: () => [], minVersion, install: { url: `https://example.test/${id}` }, signIn: [id, 'login'], detect: detectOf(id) });
  const declarations: [string, HarnessDeclaration][] = [
    ['acme', { label: 'Acme', icon: 'M0 0', color: { light: '#111111', dark: '#eeeeee' }, modes: { run: 'switch' }, program: program('acme', 'Acme', '2.0.0') } as unknown as HarnessDeclaration],
    ['beta', { label: 'Beta', icon: 'M1 1', modes: { run: 'only', mode: 'terminal' }, program: program('beta', 'Beta', '1.0.0') } as unknown as HarnessDeclaration],
  ];
  const find = vi.fn(async (query: ProgramQuery): Promise<ProgramLookup> => {
    const set = lookups.get(query.command);

    if (set !== undefined) return set;

    const path = query.override !== '' ? query.override : query.command === 'acme' ? ACME_PATH : BETA_PATH;

    return { found: query.override !== '' ? 'override' : 'path', path, launch: { file: path, args: [], program: path } };
  });
  const changed = vi.fn();
  const launchChanged = vi.fn();
  const log = vi.fn();
  const detection = new HarnessDetection({
    harnesses: () => declarations,
    values: (id) => values.get(id)!,
    exec: vi.fn(),
    env: { PATH: '/usr/bin' },
    osHome: '/home/me',
    find,
    ...(models === undefined ? {} : { models }),
    ...(listed === undefined ? {} : { listed }),
    changed,
    launchChanged,
    now: () => now,
    log,
  });
  const detect = (id: string) => declarations.find(([one]) => one === id)![1].program.detect as ReturnType<typeof detectOf>;

  return { detection, values, answers, lookups, find, changed, launchChanged, log, detect, setNow: (at: number) => (now = at) };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('HarnessDetection', () => {
  it('is checking before any run, running the override or the bare command', () => {
    const { detection, values } = setup();

    values.set('beta', { enabled: true, path: '/custom/beta' });

    expect(detection.status('acme')).toBe('checking');
    expect(detection.status('beta')).toBe('checking');
    expect(detection.launch('acme')).toEqual({ file: 'acme', args: [], program: 'acme' });
    expect(detection.launch('beta')).toEqual({ file: '/custom/beta', args: [], program: '/custom/beta' });
  });

  it('sets each result and tells of each change once', async () => {
    const { detection, changed, detect } = setup();

    await detection.all();

    expect(detection.status('acme')).toBe('ready');
    expect(detection.status('beta')).toBe('ready');
    expect(detection.launch('acme')).toEqual({ file: ACME_PATH, args: [], program: ACME_PATH });
    expect(changed).toHaveBeenCalledTimes(2);

    await detection.all();

    expect(detect('acme')).toHaveBeenCalledTimes(2);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('looks again at a harness that is not Ready, quietly while it is the same, and takes what changed', async () => {
    const list: HarnessModels = { from: 'listed', at: 1, providers: [], models: [] };
    const models = vi.fn(async () => list);
    const { detection, answers, changed, detect, lookups, values } = setup(models);

    answers.set('acme', { version: '2.0.0', signedIn: false });
    await detection.all();
    expect(detection.status('acme')).toBe('signed-out');
    changed.mockClear();
    models.mockClear();

    // Still signed out: asked, with nothing shown or read; a Ready harness is not asked.
    await Promise.all([detection.recheck('acme', 1_000), detection.recheck('acme', 1_000), detection.recheck('beta', 1_000)]);
    expect([detect('acme').mock.calls.length, detect('beta').mock.calls.length]).toEqual([2, 1]);
    expect([changed.mock.calls.length, models.mock.calls.length]).toEqual([0, 0]);

    answers.set('acme', { version: '2.0.0', signedIn: true });
    await detection.recheck('acme', 1_000);
    expect(detection.status('acme')).toBe('ready');
    expect(changed).toHaveBeenCalled();
    expect(models).toHaveBeenCalledTimes(1);

    // Installed since.
    lookups.set('beta', { missing: 'beta is not found.' });
    await detection.refresh('beta');
    expect(detection.status('beta')).toBe('not-found');
    lookups.delete('beta');
    await detection.recheck('beta', 1_000);
    expect(detection.status('beta')).toBe('ready');

    // Off: not asked.
    values.set('beta', { enabled: false, path: '' });
    const asked = detect('beta').mock.calls.length;

    await detection.recheck('beta', 1_000);
    expect(detect('beta')).toHaveBeenCalledTimes(asked);
  });

  it('drops a recheck that a newer refresh overtook', async () => {
    const { detection, answers } = setup();
    const slow = deferred<DetectAnswer>();

    answers.set('acme', { version: '2.0.0', signedIn: false });
    await detection.all();
    answers.set('acme', slow.promise);

    const recheck = detection.recheck('acme', 1_000);

    await new Promise((resolve) => setTimeout(resolve, 0));
    answers.set('acme', { version: '2.0.0', signedIn: true });
    await detection.refresh('acme');
    slow.resolve({ version: '2.0.0', signedIn: false, method: 'old' });
    await recheck;
    expect(detection.status('acme')).toBe('ready');
  });

  it('leaves a recheck to the run its changed settings start, and waits no longer than asked', async () => {
    const { detection, answers, values, lookups } = setup();
    const slow = deferred<DetectAnswer>();

    answers.set('acme', { version: '2.0.0', signedIn: false });
    await detection.all();
    answers.set('acme', slow.promise);

    const recheck = detection.recheck('acme', 5);

    await recheck;
    values.set('acme', { enabled: true, path: '/new/acme' });
    lookups.set('acme', { missing: 'Nothing there.' });
    detection.reload(() => ({ enabled: true, path: '' }));
    slow.resolve({ version: '2.0.0', signedIn: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(detection.status('acme')).toBe('not-found');
  });

  it('joins a run in progress', async () => {
    const { detection, answers, detect } = setup();
    const answer = deferred<DetectAnswer>();

    answers.set('acme', answer.promise);

    const first = detection.refresh('acme');
    const second = detection.refresh('acme');

    answer.resolve({ version: '2.0.0', signedIn: true });
    await Promise.all([first, second]);

    expect(detect('acme')).toHaveBeenCalledTimes(1);
    expect(detection.status('acme')).toBe('ready');
  });

  it('detects again with a path saved during a run before it publishes', async () => {
    const { detection, answers, values, detect, changed } = setup();
    const answer = deferred<DetectAnswer>();

    answers.set('acme', answer.promise);

    const run = detection.refresh('acme');

    await vi.waitFor(() => expect(detect('acme')).toHaveBeenCalledTimes(1));
    values.set('acme', { enabled: true, path: '/custom/acme' });
    answers.set('acme', { version: '2.0.0', signedIn: true });
    answer.resolve({ version: '2.0.0', signedIn: false });
    await run;

    const launches = detect('acme').mock.calls.map(([launch]) => launch.file);

    expect(launches).toEqual([ACME_PATH, '/custom/acme']);
    expect(detection.status('acme')).toBe('ready');
    expect(detection.launch('acme').file).toBe('/custom/acme');
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('is checking at once after a path change, then detects the new path', async () => {
    const { detection, values, detect, changed } = setup();

    await detection.all();
    changed.mockClear();

    const before = new Map(values);

    values.set('acme', { enabled: true, path: '/custom/acme' });
    detection.reload((id) => before.get(id)!);

    expect(detection.status('acme')).toBe('checking');
    expect(detection.status('beta')).toBe('ready');
    expect(changed).toHaveBeenCalled();

    await detection.refresh('acme');

    expect(detect('acme').mock.calls.at(-1)![0].file).toBe('/custom/acme');
    expect(detect('beta')).toHaveBeenCalledTimes(1);
    expect(detection.status('acme')).toBe('ready');
  });

  it('turns a harness off without detecting it', async () => {
    const { detection, values, detect, changed, find } = setup();

    await detection.all();
    changed.mockClear();

    const before = new Map(values);

    values.set('acme', { enabled: false, path: '' });
    detection.reload((id) => before.get(id)!);

    expect(changed).toHaveBeenCalledTimes(1);
    expect(detection.status('acme')).toBe('off');
    expect(detect('acme')).toHaveBeenCalledTimes(1);
    expect(find).toHaveBeenCalledTimes(2);
  });

  it('turns a harness off at once when a save also changes its path, then detects the new path and tells once the run ends', async () => {
    const { detection, values, detect, changed } = setup();

    await detection.all();
    changed.mockClear();

    const before = new Map(values);

    values.set('acme', { enabled: false, path: '/custom/acme' });
    detection.reload((id) => before.get(id)!);

    expect(detection.status('acme')).toBe('off');
    expect(changed).toHaveBeenCalled();
    changed.mockClear();

    await detection.refresh('acme');
    await Promise.resolve();

    expect(detect('acme').mock.calls.at(-1)![0].file).toBe('/custom/acme');
    expect(changed).toHaveBeenCalled();
  });

  it('turns a harness on when a save also changes a setting its sign-in reads, Checking until the run ends, then tells again', async () => {
    const { detection, values, detect, changed } = setup();

    values.set('acme', { enabled: false, path: '', home: '/a' });
    await detection.all();
    changed.mockClear();

    const before = new Map(values);

    values.set('acme', { enabled: true, path: '', home: '/b' });
    detection.reload((id) => before.get(id)!);

    expect(detection.status('acme')).toBe('checking');
    expect(changed).toHaveBeenCalled();
    changed.mockClear();

    await detection.refresh('acme');
    await Promise.resolve();

    expect(detect('acme')).toHaveBeenCalledTimes(2);
    expect(detection.status('acme')).toBe('ready');
    expect(changed).toHaveBeenCalled();
  });

  it('is Checking at once after a change of a setting other than the path, and tells once the run ends with the same result', async () => {
    const { detection, values, changed } = setup();

    values.set('acme', { enabled: true, path: '', home: '/a' });
    await detection.all();

    const before = new Map(values);

    values.set('acme', { enabled: true, path: '', home: '/b' });
    detection.reload((id) => before.get(id)!);
    expect(detection.status('acme')).toBe('checking');
    expect(detection.foundLaunch('acme')).toBeNull();

    changed.mockClear();
    await detection.refresh('acme');
    await Promise.resolve();

    expect(detection.status('acme')).toBe('ready');
    expect(changed).toHaveBeenCalled();
  });

  it("tells of a harness's new launch once, when a run finds one other than the one it ran before", async () => {
    const { detection, values, lookups, launchChanged } = setup();

    // The first run finds each program where the bare command ran before it.
    await detection.all();
    expect(launchChanged.mock.calls).toEqual([['acme'], ['beta']]);

    await detection.all();
    expect(launchChanged).toHaveBeenCalledTimes(2);

    lookups.set('acme', { found: 'location', path: '/moved/acme', launch: { file: '/moved/acme', args: [], program: '/moved/acme' } });
    await detection.refresh('acme');
    expect(launchChanged.mock.calls.slice(2)).toEqual([['acme']]);

    // A new path is Checking until detection finds the program there, which tells again.
    lookups.delete('acme');
    const before = new Map(values);

    values.set('acme', { enabled: true, path: '/custom/acme' });
    detection.reload((id) => before.get(id)!);
    expect(detection.foundLaunch('acme')).toBeNull();
    await detection.refresh('acme');

    expect(detection.foundLaunch('acme')?.file).toBe('/custom/acme');
    expect(launchChanged.mock.calls.slice(3)).toEqual([['acme']]);
  });

  it('detects again only the results older than the age given', async () => {
    const { detection, detect, setNow } = setup();

    // Acme's result is from 1 000 and Beta's, which has none yet, from 5 000.
    await detection.refresh('acme');
    setNow(5_000);
    await detection.stale(10_000);

    expect(detect('acme')).toHaveBeenCalledTimes(1);
    expect(detect('beta')).toHaveBeenCalledTimes(1);

    setNow(12_000);
    await detection.stale(10_000);

    expect(detect('acme')).toHaveBeenCalledTimes(2);
    expect(detect('beta')).toHaveBeenCalledTimes(1);
  });

  it('lists the waits of the harnesses that are not ready', async () => {
    const { detection, answers } = setup();

    answers.set('beta', { version: '1.0.0', signedIn: false });
    await detection.all();

    expect(detection.waits()).toEqual({ beta: expect.stringContaining('Beta') });
  });

  it('refuses a resume while the harness is Checking, which a manual start may take, and where a manual start is refused', async () => {
    const { detection, lookups } = setup();

    expect(detection.startRefusal('acme')).toBeNull();
    expect(detection.resumeRefusal('acme')).toBe('Checking Acme.');

    lookups.set('beta', { missing: 'Beta is not installed.' });
    await detection.all();

    expect(detection.resumeRefusal('acme')).toBeNull();
    expect(detection.resumeRefusal('beta')).toBe(detection.startRefusal('beta'));
    expect(detection.resumeRefusal('beta')).not.toBeNull();
  });

  it('refuses a manual start only in a harness it cannot start in', async () => {
    const { detection, answers, lookups } = setup();

    expect(detection.startRefusal('acme')).toBeNull();

    answers.set('acme', { version: '2.0.0', signedIn: false });
    lookups.set('beta', { missing: 'Beta is not installed.' });
    await detection.all();

    expect(detection.startRefusal('acme')).toBeNull();
    expect(detection.startRefusal('beta')).toEqual(expect.stringContaining('Beta'));
  });

  it('waits for the first result', async () => {
    const { detection, answers } = setup();
    const answer = deferred<DetectAnswer>();

    answers.set('acme', answer.promise);

    const run = detection.refresh('acme');
    const settled = detection.settled('acme', 60_000);

    answer.resolve({ version: '2.0.0', signedIn: true });
    await settled;

    expect(detection.status('acme')).toBe('ready');
    await run;
  });

  it('stops waiting for the first result after the time given', async () => {
    vi.useFakeTimers();

    const { detection, answers } = setup();
    const answer = deferred<DetectAnswer>();
    let done = false;

    answers.set('acme', answer.promise);

    const run = detection.refresh('acme');
    const settled = detection.settled('acme', 1_000).then(() => (done = true));

    await vi.advanceTimersByTimeAsync(999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await settled;

    expect(detection.status('acme')).toBe('checking');

    answer.resolve({ version: '2.0.0', signedIn: true });
    await run;
  });

  it("gives the path only to this computer's page, and never in a reason", async () => {
    const { detection, lookups } = setup();

    lookups.set('beta', { error: "Beta's command script cannot be run without a shell.", path: BETA_PATH });
    await detection.all();

    const local = detection.states(true);
    const remote = detection.states(false);

    expect(local.map(({ path }) => path)).toEqual([ACME_PATH, BETA_PATH]);
    expect(remote.every((state) => !('path' in state))).toBe(true);
    expect(local.find(({ id }) => id === 'beta')).toMatchObject({ status: 'error', reason: expect.any(String) });
    for (const { reason } of local) expect(reason ?? '').not.toContain('/opt/');
    expect(local.find(({ id }) => id === 'acme')).toMatchObject({ status: 'ready', version: '2.0.0', minVersion: '2.0.0', found: 'path', signIn: 'Acme plan', enabled: true, checkedAt: 1_000 });
    expect(local.map(({ detected, detectedReason }) => [detected, detectedReason])).toEqual([['ready', null], ['error', "Beta's command script cannot be run without a shell."]]);
    expect(local.map(({ mark }) => mark)).toEqual([{ label: 'Acme', icon: 'M0 0', color: { light: '#111111', dark: '#eeeeee' } }, { label: 'Beta', icon: 'M1 1' }]);
  });

  it('shows a detection that throws as an error naming no path', async () => {
    const { detection, detect, log } = setup();

    detect('acme').mockRejectedValueOnce(new Error(`spawn ${ACME_PATH} EACCES`));
    await detection.refresh('acme');

    expect(detection.status('acme')).toBe('error');
    expect(detection.reason('acme')).toContain('Acme');
    expect(detection.reason('acme')).not.toContain(ACME_PATH);
    expect(log).toHaveBeenCalledWith(expect.any(String), 'warn');
  });
});

describe('harnessStatusRoutes', () => {
  async function ask(detection: HarnessDetection, body: unknown, remote: boolean): Promise<HarnessStates> {
    const [route] = harnessStatusRoutes(detection);
    const reply = declared(route!.route, await route!.answer(body, { key: '', remote }));

    expect(reply.status).toBe(200);

    return reply.body as HarnessStates;
  }

  it('refreshes only the harness named', async () => {
    const { detection, detect } = setup();
    const states = await ask(detection, { refresh: 'all', harness: 'beta' }, false);

    expect(detect('acme')).not.toHaveBeenCalled();
    expect(detect('beta')).toHaveBeenCalledTimes(1);
    expect(states.harnesses.map(({ id, status }) => [id, status])).toEqual([['acme', 'checking'], ['beta', 'ready']]);
  });

  it('refreshes every harness without one named', async () => {
    const { detection, detect } = setup();

    await ask(detection, { refresh: 'all' }, false);

    expect(detect('acme')).toHaveBeenCalledTimes(1);
    expect(detect('beta')).toHaveBeenCalledTimes(1);
  });

  it('answers without detecting when asked for none', async () => {
    const { detection, detect } = setup();
    const states = await ask(detection, { refresh: 'none' }, false);

    expect(detect('acme')).not.toHaveBeenCalled();
    expect(states.harnesses.every(({ status }) => status === 'checking')).toBe(true);
  });

  it('leaves the paths out for a paired device', async () => {
    const { detection } = setup();
    const local = await ask(detection, { refresh: 'all' }, false);
    const remote = await ask(detection, { refresh: 'none' }, true);

    expect(local.harnesses.map(({ path }) => path)).toEqual([ACME_PATH, BETA_PATH]);
    expect(remote.harnesses.every((state) => !('path' in state))).toBe(true);
  });
});

describe('model lists', () => {
  const model = (id: string, fields: Partial<HarnessModel> = {}): HarnessModel => ({ harness: 'acme', id, label: id, coding: null, efforts: [], speeds: [], isDefault: false, from: 'listed', hidden: false, via: 'sign-in', ...fields });
  const list = (at: number, ...ids: string[]): HarnessModels => ({ from: 'listed', at, models: ids.map((id, index) => model(id, { family: 'a', generation: String(9 - index) })), providers: [] });

  it('reads a list as part of a run, Checking until it settles, and shows it with Models shown applied', async () => {
    const read = deferred<HarnessModels>();
    const models = vi.fn<NonNullable<DetectionDeps['models']>>(async (id) => (id === 'acme' ? read.promise : list(1, 'b-1')));
    const { detection, values } = setup(models);
    values.set('acme', { enabled: true, path: '', models: { 'a-1': 'shown' } });

    const run = detection.refresh('acme');
    await vi.waitFor(() => expect(models).toHaveBeenCalledWith('acme', expect.anything()));
    expect(detection.status('acme')).toBe('checking');
    expect(detection.modelList('acme')).toBeNull();

    read.resolve(list(5, 'a-2', 'a-1', 'a-0'));
    await run;
    expect(detection.status('acme')).toBe('ready');
    expect(detection.states(true)[0]!.models).toMatchObject({ from: 'listed', at: 5, models: [{ id: 'a-2', shown: true, rule: 'newest' }, { id: 'a-1', shown: true, rule: 'you' }, { id: 'a-0', shown: false, rule: 'older' }] });
  });

  it('gives each list it reads to `listed` before the harness leaves Checking, as Settings fills in its model from it', async () => {
    const read = list(5, 'a-2', 'a-1');
    const heard: Array<[string, HarnessModels, string]> = [];
    // The callback reads the detection it is given to, made after it.
    const made: { detection?: HarnessDetection } = {};
    const { detection, answers } = setup(vi.fn<NonNullable<DetectionDeps['models']>>(async () => read), (id, one) => heard.push([id, one, made.detection!.status(id)]));

    made.detection = detection;
    answers.set('beta', { error: 'Beta did not answer --version.' });
    await detection.refresh('acme');
    await detection.refresh('beta');

    expect(heard).toEqual([['acme', read, 'checking']]);
    expect(detection.status('acme')).toBe('ready');
  });

  it('keeps the last list with the error when a read fails or is slow, and reads none for a harness that cannot run', async () => {
    vi.useFakeTimers();
    const models = vi.fn<NonNullable<DetectionDeps['models']>>().mockResolvedValueOnce(list(1, 'a-1')).mockRejectedValueOnce(new Error('down')).mockReturnValueOnce(new Promise(() => {}));
    const { detection, answers } = setup(models);

    await detection.refresh('acme');
    await detection.refresh('acme');
    expect(detection.modelList('acme')).toMatchObject({ models: [{ id: 'a-1' }], error: 'Could not read the harness\'s models.' });

    const slow = detection.refresh('acme');
    await vi.advanceTimersByTimeAsync(MODELS_MS);
    await slow;
    expect(detection.modelList('acme')).toMatchObject({ models: [{ id: 'a-1' }], error: 'The harness did not list its models in time.' });

    answers.set('beta', { error: 'Beta did not answer --version.' });
    await detection.refresh('beta');
    expect(models).not.toHaveBeenCalledWith('beta', expect.anything());
    expect(detection.states(true)[1]).not.toHaveProperty('models');
  });

  it('detects and lists the new path when it is saved during a list read, keeping no list read from the old one', async () => {
    const first = deferred<HarnessModels>();
    const models = vi.fn<NonNullable<DetectionDeps['models']>>().mockResolvedValueOnce(list(1, 'a-1')).mockReturnValueOnce(first.promise).mockRejectedValueOnce(new Error('down'));
    const { detection, values, detect } = setup(models);

    await detection.refresh('acme');

    const run = detection.refresh('acme');

    await vi.waitFor(() => expect(models).toHaveBeenCalledTimes(2));

    const before = new Map(values);

    values.set('acme', { enabled: true, path: '/custom/acme' });
    detection.reload((id) => before.get(id)!);
    first.resolve(list(2, 'old'));
    await run;

    expect(detect('acme').mock.calls.at(-1)![0].file).toBe('/custom/acme');
    expect(detection.status('acme')).toBe('ready');
    expect(detection.launch('acme').file).toBe('/custom/acme');
    expect(detection.modelList('acme')).toMatchObject({ models: [], error: 'Could not read the harness\'s models.' });
  });

  it('tells the queue when a refresh of a Ready harness starts and ends its list read, showing Checking meanwhile', async () => {
    const second = deferred<HarnessModels>();
    const models = vi.fn<NonNullable<DetectionDeps['models']>>().mockResolvedValueOnce(list(1, 'a-1')).mockReturnValueOnce(second.promise);
    const { detection, changed } = setup(models);

    await detection.refresh('acme');
    changed.mockClear();

    const run = detection.refresh('acme');

    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    expect(detection.status('acme')).toBe('checking');
    expect(detection.states(true)[0]).toMatchObject({ detected: 'checking', detectedReason: 'Checking Acme.' });

    second.resolve(list(2, 'a-1'));
    await run;
    expect(changed).toHaveBeenCalledTimes(2);
    expect(detection.states(true)[0]).toMatchObject({ detected: 'ready', detectedReason: null });
  });

  it('reads no list for a harness that is off, and reads it once the harness is switched on', async () => {
    const read = deferred<HarnessModels>();
    const models = vi.fn<NonNullable<DetectionDeps['models']>>(() => read.promise);
    const { detection, values, detect } = setup(models);

    values.set('acme', { enabled: false, path: '' });
    await detection.refresh('acme');
    expect(models).not.toHaveBeenCalled();
    expect(detection.states(true)[0]).not.toHaveProperty('models');

    const before = new Map(values);

    values.set('acme', { enabled: true, path: '' });
    detection.reload((id) => before.get(id)!);
    await vi.waitFor(() => expect(models).toHaveBeenCalledTimes(1));
    expect(detection.status('acme')).toBe('checking');

    read.resolve(list(3, 'a-1'));
    await detection.refresh('acme');
    expect(detect('acme')).toHaveBeenCalledTimes(1);
    expect(detection.status('acme')).toBe('ready');
    expect(detection.states(true)[0]!.models).toMatchObject({ at: 3, models: [{ id: 'a-1' }] });
  });

  it('logs a failed read with its message and answers an error that names no path', async () => {
    const { detection, log } = setup(async () => {
      throw new Error(`spawn ${ACME_PATH} ENOENT`);
    });

    await detection.refresh('acme');

    expect(log).toHaveBeenCalledWith(expect.stringContaining(ACME_PATH), 'warn');
    expect(JSON.stringify(detection.states(false))).not.toContain(ACME_PATH);
    expect(detection.states(false)[0]!.models).toMatchObject({ error: 'Could not read the harness\'s models.' });
  });

  it('does not detect again when only a model setting changes', async () => {
    const { detection, values, detect } = setup(async () => list(1));
    await detection.all();
    const before = values.get('acme')!;

    values.set('acme', { ...before, model: 'a-1', effort: 'high', speed: 'fast', models: { 'a-1': 'hidden' }, providers: { x: 'shown' } });
    detection.reload(() => before);
    expect(detection.status('acme')).toBe('ready');
    expect(detect('acme')).toHaveBeenCalledTimes(1);
  });
});
