import { describe, expect, it } from 'vitest';
import { isPlaybookName, parsePlaybook, parsePlaybooks, playbookChoices, playbookRefusal, movedPlaybook } from '../playbook.js';
import type { Playbook, TaskPlaybook, TriagePlaybook } from '../playbook.js';
import { HARNESSES, STUB_HARNESSES } from '../../harnesses/test/harnesses.js';

describe('parsePlaybook', () => {
  it('reads every key', () => {
    const entry = {
      description: 'Defect: research it',
      autoStart: true,
      requiresWorktree: true,
      harness: 'codex',
      permissionMode: 'acceptEdits',
      model: { follow: 'opus' },
      effort: 'high',
      speed: 'fast',
      reports: ['worktree', 'done'],
      returnOf: ['support:how-to'],
      focus: 'pr',
      concurrency: 2,
      template: 'Research {{ticket.sourceKey}}.\n',
    };

    expect(parsePlaybook('support:defect', entry, HARNESSES)).toEqual({
      playbook: {
        name: 'support:defect',
        description: 'Defect: research it',
        kind: 'task',
        autoStart: true,
        requiresWorktree: true,
        harness: 'codex',
        permissionMode: 'acceptEdits',
        model: { follow: 'opus' },
        effort: 'high',
        speed: 'fast',
        reports: ['done', 'worktree'],
        approvalSends: false,
        returnOf: ['support:how-to'],
        focus: 'pr',
        concurrency: 2,
        template: 'Research {{ticket.sourceKey}}.\n',
      },
    });
  });

  it('applies defaults, and reads null as unset', () => {
    expect(parsePlaybook('support:defect', { description: 'Defect', model: null, permissionMode: null, concurrency: null, template: 'Research.' }, HARNESSES)).toEqual({
      playbook: {
        name: 'support:defect',
        description: 'Defect',
        kind: 'task',
        autoStart: false,
        requiresWorktree: false,
        harness: null,
        permissionMode: null,
        model: null,
        effort: null,
        speed: null,
        reports: [],
        approvalSends: false,
        returnOf: [],
        focus: null,
        template: 'Research.',
      },
    });
    expect(parsePlaybook('triage:github', { description: 'Triage', kind: 'triage', template: 'Classify.' }, HARNESSES)).toEqual({
      playbook: { name: 'triage:github', description: 'Triage', kind: 'triage', rates: false, template: 'Classify.' },
    });
  });

  it('reads a model ID, the harness default and a followed family, and refuses any other shape', () => {
    const entry = (model: unknown) => ({ description: 'Defect', template: 'Research.', model });
    const model = (value: unknown) => {
      const parsed = parsePlaybook('support:defect', entry(value), HARNESSES);

      return 'playbook' in parsed && parsed.playbook.kind === 'task' ? parsed.playbook.model : parsed;
    };

    expect(model('claude-opus-5-5')).toEqual({ id: 'claude-opus-5-5' });
    // An older build's "default" reads as unset, so the harness's model in Settings applies.
    expect(model('default')).toBeNull();
    expect(model({ follow: 'opus' })).toEqual({ follow: 'opus' });
    expect(model('')).toBeNull();
    expect(model({ follow: '' })).toEqual({ error: 'model must be a model ID or {"follow": family}.', key: 'model' });
    expect(model(['opus'])).toEqual({ error: 'model must be a model ID or {"follow": family}.', key: 'model' });
  });

  it('loads a triage playbook that sets keys only a task playbook uses, without them', () => {
    const entry = { description: 'Triage', kind: 'triage', autoStart: true, requiresWorktree: true, harness: 'codex', permissionMode: 'acceptEdits', model: 'opus', template: 'Classify.' };

    expect(parsePlaybook('triage:github', entry, HARNESSES)).toEqual({ playbook: { name: 'triage:github', description: 'Triage', kind: 'triage', rates: false, template: 'Classify.' }, warnings: expect.any(Array) });
  });

  it('lets no field of one kind be set or read on the other', () => {
    const task: TaskPlaybook = {
      name: 'dev:develop',
      description: 'Develop',
      kind: 'task',
      autoStart: false,
      requiresWorktree: false,
      harness: null,
      permissionMode: null,
      model: null,
      effort: null,
      speed: null,
      reports: [],
      approvalSends: false,
      returnOf: [],
      focus: null,
      template: 'Develop.',
    };
    // @ts-expect-error rates is a triage playbook's field.
    const rated: Playbook = { name: 'dev:develop', description: 'Develop', kind: 'task', autoStart: false, requiresWorktree: false, harness: null, permissionMode: null, model: null, effort: null, speed: null, reports: [], approvalSends: false, returnOf: [], focus: null, template: 'Develop.', rates: true };
    // @ts-expect-error reports is a task playbook's field.
    const reporting: TriagePlaybook = { name: 'triage:github', description: 'Triage', kind: 'triage', rates: false, template: 'Classify.', reports: [] };
    const focusOf = (playbook: Playbook) =>
      // @ts-expect-error focus is read only once the playbook is known to be a task playbook.
      playbook.focus;

    expect([task.kind, rated.kind, reporting.kind, focusOf(task)]).toEqual(['task', 'task', 'triage', null]);
  });

  it('reads an empty model as unset', () => {
    const result = parsePlaybook('dev:x', { description: 'x', model: '', template: 'body' }, HARNESSES);

    expect(result).toMatchObject({ playbook: { model: null } });
  });

  it('reads approvalSends beside the review report, and rates on a triage playbook', () => {
    const sends = parsePlaybook('dev:review-pr', { description: 'x', reports: ['review'], approvalSends: true, template: 'body' }, HARNESSES);
    const rates = parsePlaybook('triage:zoho', { description: 'x', kind: 'triage', rates: true, template: 'body' }, HARNESSES);

    expect(sends).toMatchObject({ playbook: { reports: ['review'], approvalSends: true } });
    expect(rates).toMatchObject({ playbook: { rates: true } });
  });

  it('reads reviewBeforeDone only beside the done and review reports, and leaves it out while off', () => {
    expect(parsePlaybook('dev:fix', { description: 'x', reports: ['done', 'review'], reviewBeforeDone: true, template: 'body' }, HARNESSES)).toMatchObject({ playbook: { reports: ['done', 'review'], reviewBeforeDone: true } });
    expect(parsePlaybook('dev:fix', { description: 'x', reports: ['done', 'review'], reviewBeforeDone: false, template: 'body' }, HARNESSES)).not.toHaveProperty('playbook.reviewBeforeDone');

    for (const reports of [['done'], ['review'], []]) {
      expect(parsePlaybook('dev:fix', { description: 'x', reports, reviewBeforeDone: true, template: 'body' }, HARNESSES)).toEqual({
        error: 'reviewBeforeDone applies only to a playbook whose reports include done and review.',
        key: 'reviewBeforeDone',
      });
    }

    expect(parsePlaybook('dev:fix', { description: 'x', reports: ['done', 'review'], reviewBeforeDone: 'yes', template: 'body' }, HARNESSES)).toEqual({ error: 'reviewBeforeDone must be true or false.', key: 'reviewBeforeDone' });
  });

  it('reads approveInNewSession only beside the review report, and leaves it out while off', () => {
    expect(parsePlaybook('dev:post', { description: 'x', reports: ['review'], approveInNewSession: true, template: 'body' }, HARNESSES)).toMatchObject({ playbook: { reports: ['review'], approveInNewSession: true } });
    expect(parsePlaybook('dev:post', { description: 'x', reports: ['review'], approveInNewSession: false, template: 'body' }, HARNESSES)).not.toHaveProperty('playbook.approveInNewSession');
    expect(parsePlaybook('dev:post', { description: 'x', reports: ['done'], approveInNewSession: true, template: 'body' }, HARNESSES)).toEqual({
      error: 'approveInNewSession applies only to a playbook whose reports include review.',
      key: 'approveInNewSession',
    });
    expect(parsePlaybook('dev:post', { description: 'x', reports: ['review'], approveInNewSession: 'yes', template: 'body' }, HARNESSES)).toEqual({ error: 'approveInNewSession must be true or false.', key: 'approveInNewSession' });
  });

  it('reads the earlier approval report as review, once, with approvalSends, and warns that a save writes the new name', () => {
    const earlier = parsePlaybook('dev:review-pr', { description: 'x', reports: ['approval', 'done', 'review'], approvalSends: true, template: 'body' }, HARNESSES);

    expect(earlier).toEqual({
      playbook: expect.objectContaining({ reports: ['done', 'review'], approvalSends: true }),
      warnings: [{ path: 'playbooks.dev:review-pr.reports', message: 'playbooks.dev:review-pr.reports lists approval, now named review. The new name will be written when you save the playbook.', scope: 'warning' }],
    });
    expect(parsePlaybook('dev:review-pr', { description: 'x', reports: ['review'], template: 'body' }, HARNESSES)).not.toHaveProperty('warnings');
  });

  it('reads returnOf as distinct playbook names', () => {
    const result = parsePlaybook('dev:qa-failure', { description: 'x', returnOf: ['dev:qa-question', 'dev:develop', 'dev:qa-question'], template: 'body' }, HARNESSES);

    expect(result).toMatchObject({ playbook: { returnOf: ['dev:qa-question', 'dev:develop'] } });
  });

  it.each([
    ['a bad name', 'Dev:x', { description: 'x', template: 'body' }, 'The namespace and the name must be lowercase letters, digits and hyphens.', null],
    ['a name without a namespace', 'triage', { description: 'x', template: 'body' }, 'The namespace and the name must be lowercase letters, digits and hyphens.', null],
    ['an entry that is not an object', 'dev:x', 'body', 'A playbook entry must be a JSON object.', null],
    ['an array entry', 'dev:x', [], 'A playbook entry must be a JSON object.', null],
    ['unknown keys', 'dev:x', { description: 'x', auto: true, color: 'red', template: 'body' }, 'Unknown keys: auto, color.', null],
    ['no description', 'dev:x', { template: 'body' }, 'description is required.', 'description'],
    ['an empty description', 'dev:x', { description: '', template: 'body' }, 'description is required.', 'description'],
    ['a two-line description', 'dev:x', { description: 'a\nb', template: 'body' }, 'description must be one line.', 'description'],
    ['a description that is not a string', 'dev:x', { description: 3, template: 'body' }, 'description must be a string.', 'description'],
    ['a bad kind', 'dev:x', { description: 'x', kind: 'setup', template: 'body' }, 'kind must be task or triage.', 'kind'],
    ['a string autoStart', 'dev:x', { description: 'x', autoStart: 'true', template: 'body' }, 'autoStart must be true or false.', 'autoStart'],
    ['a numeric requiresWorktree', 'dev:x', { description: 'x', requiresWorktree: 1, template: 'body' }, 'requiresWorktree must be true or false.', 'requiresWorktree'],
    ['a bad approvalSends', 'dev:x', { description: 'x', reports: ['review'], approvalSends: 'yes', template: 'body' }, 'approvalSends must be true or false.', 'approvalSends'],
    ['approvalSends without the review report', 'dev:x', { description: 'x', reports: ['done'], approvalSends: true, template: 'body' }, 'approvalSends applies only to a playbook whose reports include review.', 'approvalSends'],
    ['a bad permissionMode', 'dev:x', { description: 'x', permissionMode: 'yolo', template: 'body' }, 'permissionMode must be one of acceptEdits, auto, bypassPermissions.', 'permissionMode'],
    ['a bad harness', 'dev:x', { description: 'x', harness: 'gemini', template: 'body' }, 'harness must be one of claude, codex.', 'harness'],
    ['a retired permissionMode', 'dev:x', { description: 'x', harness: 'codex', permissionMode: 'plan', template: 'body' }, 'permissionMode must be one of acceptEdits, auto, bypassPermissions.', 'permissionMode'],
    ['reports as a comma-separated string', 'dev:x', { description: 'x', reports: 'done, approval', template: 'body' }, 'reports must be a list of strings.', 'reports'],
    ['a report that is not a string', 'dev:x', { description: 'x', reports: ['done', 1], template: 'body' }, 'reports must be a list of strings.', 'reports'],
    ['an unknown report', 'dev:x', { description: 'x', reports: ['done', 'stage', 'blocked'], template: 'body' }, 'reports can list done, review, worktree, playbook, not stage, blocked.', 'reports'],
    ['the withdrawn paste report', 'dev:x', { description: 'x', reports: ['review', 'paste'], template: 'body' }, 'reports can list done, review, worktree, playbook, not paste.', 'reports'],
    ['reports on a triage playbook', 'dev:x', { description: 'x', kind: 'triage', reports: ['done'], template: 'body' }, 'reports applies only to a task playbook.', 'reports'],
    ['a bad rates', 'dev:x', { description: 'x', kind: 'triage', rates: 'yes', template: 'body' }, 'rates must be true or false.', 'rates'],
    ['rates on a task playbook', 'dev:x', { description: 'x', rates: true, template: 'body' }, 'rates applies only to a triage playbook.', 'rates'],
    ['returnOf as a string', 'dev:x', { description: 'x', returnOf: 'dev:y', template: 'body' }, 'returnOf must be a list of strings.', 'returnOf'],
    ['a returnOf entry that is not a playbook name', 'dev:x', { description: 'x', returnOf: ['dev:ok', 'review'], template: 'body' }, 'returnOf must list other playbook names, not review.', 'returnOf'],
    ['a returnOf entry naming the playbook itself', 'dev:x', { description: 'x', returnOf: ['dev:x'], template: 'body' }, 'returnOf must list other playbook names, not dev:x.', 'returnOf'],
    ['returnOf on a triage playbook', 'dev:x', { description: 'x', kind: 'triage', returnOf: ['dev:y'], template: 'body' }, 'returnOf applies only to a task playbook.', 'returnOf'],
    ['an unknown focus', 'dev:x', { description: 'x', focus: 'comment', template: 'body' }, 'focus must be one of ticket, pr.', 'focus'],
    ['a focus that is not a string', 'dev:x', { description: 'x', focus: true, template: 'body' }, 'focus must be a string.', 'focus'],
    ['focus on a triage playbook', 'dev:x', { description: 'x', kind: 'triage', focus: 'ticket', template: 'body' }, 'focus applies only to a task playbook.', 'focus'],
    ['a zero concurrency', 'dev:x', { description: 'x', concurrency: 0, template: 'body' }, 'concurrency must be a whole number of at least 1.', 'concurrency'],
    ['a fractional concurrency', 'dev:x', { description: 'x', concurrency: 1.5, template: 'body' }, 'concurrency must be a whole number of at least 1.', 'concurrency'],
    ['a string concurrency', 'dev:x', { description: 'x', concurrency: '2', template: 'body' }, 'concurrency must be a whole number of at least 1.', 'concurrency'],
    ['no template', 'dev:x', { description: 'x' }, 'The prompt template is empty.', 'template'],
    ['a blank template', 'dev:x', { description: 'x', template: '  \n' }, 'The prompt template is empty.', 'template'],
    ['a template that is not a string', 'dev:x', { description: 'x', template: ['a'] }, 'template must be a string.', 'template'],
  ])('refuses %s, naming the key at fault where there is one', (_case, name, entry, error, key) => {
    expect(parsePlaybook(name, entry, HARNESSES)).toEqual(key === null ? { error } : { error, key });
  });
});

describe('parsePlaybook with models.default.harness', () => {
  it('loads each shared permission mode in a playbook that names no harness, whichever built-in harness runs it', () => {
    for (const mode of ['acceptEdits', 'auto', 'bypassPermissions']) {
      for (const harness of ['claude', 'codex']) {
        expect(parsePlaybook('dev:x', { description: 'x', permissionMode: mode, template: 'body' }, HARNESSES, harness)).toMatchObject({ playbook: { harness: null, permissionMode: mode } });
      }
    }
  });
});

describe('parsePlaybook with registered harnesses', () => {
  it('takes the harnesses and modes they declare, and checks a task playbook’s mode against the harness it runs in', () => {
    const parse = (entry: Record<string, unknown>, defaultHarness?: string) => parsePlaybook('dev:x', { description: 'x', template: 'body', ...entry }, STUB_HARNESSES, defaultHarness);

    expect(parse({ harness: 'claude' })).toEqual({ error: 'harness must be one of acme, beta.', key: 'harness' });
    expect(parse({ permissionMode: 'acceptEdits' })).toEqual({ error: 'permissionMode must be one of careful, bold.', key: 'permissionMode' });
    expect(parse({ harness: 'beta', permissionMode: 'bold' })).toEqual({ error: "A Beta playbook's permissionMode must be one of careful." });
    expect(parse({ permissionMode: 'bold' }, 'beta')).toEqual({ error: 'models.default.harness runs this playbook in Beta, whose permissionMode must be one of careful.' });
    expect(parse({ permissionMode: 'bold' })).toMatchObject({ playbook: { harness: null, permissionMode: 'bold' } });
    expect(parse({ kind: 'triage', harness: 'beta', permissionMode: 'bold' })).toEqual({ playbook: { name: 'dev:x', description: 'x', kind: 'triage', rates: false, template: 'body' }, warnings: expect.any(Array) });
    expect(parsePlaybooks({ 'dev:x': { description: 'x', permissionMode: 'bold', template: 'body' } }, STUB_HARNESSES, 'beta').errors).toHaveLength(1);
  });
});

describe("a playbook's older provider key", () => {
  it('is refused as an unknown key', () => {
    expect(parsePlaybook('dev:x', { description: 'x', template: 'body', provider: 'beta' }, STUB_HARNESSES)).toEqual({ error: 'Unknown keys: provider.' });
  });
});

describe('parsePlaybooks', () => {
  it('reads each entry sorted by name, and leaves out invalid ones with their errors', () => {
    const { playbooks, errors } = parsePlaybooks({
      'support:defect': { description: 'Defect', template: 'Research.' },
      'dev:qa-failure': { description: 'QA failed', autoStart: true, template: '/address-feedback' },
      'dev:broken': { description: 'x' },
      'dev:Upper': { description: 'x', template: 'body' },
    }, HARNESSES);

    expect([...playbooks.keys()]).toEqual(['dev:qa-failure', 'support:defect']);
    expect(playbooks.get('dev:qa-failure')).toMatchObject({ autoStart: true });
    expect(errors).toEqual([
      { name: 'dev:Upper', error: 'The namespace and the name must be lowercase letters, digits and hyphens.' },
      { name: 'dev:broken', error: 'The prompt template is empty.' },
    ]);
  });

  it('treats a missing playbooks key as none', () => {
    expect(parsePlaybooks(undefined, HARNESSES)).toEqual({ playbooks: new Map(), errors: [], warnings: [] });
  });
});

describe('isPlaybookName', () => {
  it('takes namespace:name in lowercase letters, digits and hyphens', () => {
    expect(['dev:develop', 'support:how-to', '1:2'].map(isPlaybookName)).toEqual([true, true, true]);
    expect(['dev', 'dev:', ':x', 'Dev:x', 'dev:x:y', 'dev:-x', '../x:y', 'dev:x.md'].map(isPlaybookName)).toEqual([false, false, false, false, false, false, false, false]);
  });
});

describe('playbookChoices', () => {
  it("offers the playbooks of the ticket's project in its playbook's namespace, and those that name no project", () => {
    const { playbooks } = parsePlaybooks(
      {
        'dev:fix': { description: 'Fixes it.', template: 'Fix it.', projectKey: 'acme' },
        'dev:review': { description: 'Reviews it.', template: 'Review it.', projectKey: 'acme' },
        'dev:sweep': { description: 'Sweeps it.', template: 'Sweep it.', projectKey: 'contoso' },
      },
      HARNESSES,
    );

    expect(playbooks.get('dev:fix')?.project).toBe('acme');
    expect(playbookChoices('dev:fix', 'board', 'acme', playbooks)).toEqual(['dev:fix', 'dev:review']);
    expect(playbookChoices('dev:sweep', 'board', 'contoso', playbooks)).toEqual(['dev:sweep']);
    // The ticket's project decides, not the project the playbook names now.
    expect(playbookChoices('dev:sweep', 'board', 'acme', playbooks)).toEqual(['dev:fix', 'dev:review']);
  });
});

describe('playbookRefusal', () => {
  const { playbooks } = parsePlaybooks(
    {
      'dev:fix': { description: 'Fixes it.', template: 'Fix it.', projectKey: 'contoso' },
      'dev:review': { description: 'Reviews it.', template: 'Review it.', projectKey: 'acme' },
    },
    HARNESSES,
  );

  it('refuses keeping a playbook that moved to another project, by its name or none, and admits a choice of the ticket’s project', () => {
    expect(playbookRefusal('dev:fix', 'board', null, 'acme', playbooks)).toBe(movedPlaybook('dev:fix'));
    expect(playbookRefusal('dev:fix', 'board', 'dev:fix', 'acme', playbooks)).toBe(movedPlaybook('dev:fix'));
    expect(playbookRefusal('dev:fix', 'board', 'dev:review', 'acme', playbooks)).toBeNull();
    expect(playbookRefusal('dev:review', 'board', 'dev:fix', 'acme', playbooks)).not.toBeNull();
    expect(playbookRefusal('dev:fix', 'board', null, 'contoso', playbooks)).toBeNull();
  });
});
