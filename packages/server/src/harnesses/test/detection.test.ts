import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Detection, HarnessDeclaration, HarnessProgram, HarnessValues } from '@volant/domain/contract/harness';
import type { ProgramLookup, ProgramQuery } from '@volant/core/program';
import { HARNESS_STATUS } from '@volant/shared/routes/harnessRoutes';
import type { HarnessStates } from '@volant/shared/routes/harnessRoutes';
import { declared } from '../../routes/test/declared.js';
import { HarnessDetection, harnessStatusRoutes } from '../detection.js';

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
function setup() {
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
    expect(local.map(({ mark, runs }) => [mark, runs])).toEqual([
      [{ label: 'Acme', icon: 'M0 0', color: { light: '#111111', dark: '#eeeeee' } }, 'switch'],
      [{ label: 'Beta', icon: 'M1 1' }, 'terminal'],
    ]);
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
