import { describe, expect, it } from 'vitest';
import { autoStartOf, parseSettings, sourceProject } from '../settings.js';
import { STUB_HARNESSES } from '../../harnesses/test/harnesses.js';

/** The parse's error messages, or its settings. */
const parse = (value: unknown) => {
  const result = parseSettings(JSON.stringify(value), STUB_HARNESSES);

  return 'errors' in result ? { errors: result.errors.map((issue) => issue.message) } : result.settings;
};

const PROJECTS = { 'acme-shop': { name: 'ACME Shop' }, 'home-lab': { name: 'Home lab' } };

describe("a project's tile", () => {
  it('reads its color and abbreviation, keeping the abbreviation in capitals, and leaves them out where unset', () => {
    const settings = parse({ projects: { 'acme-shop': { name: 'ACME Shop', color: 'teal', abbreviation: 'a1' }, 'home-lab': { name: 'Home lab' } } });

    expect('projects' in settings && settings.projects).toEqual({ 'acme-shop': { name: 'ACME Shop', managedBy: null, color: 'teal', abbreviation: 'A1' }, 'home-lab': { name: 'Home lab', managedBy: null } });
  });

  it('refuses a color not in the palette and an abbreviation that is empty, spaced or longer than two characters', () => {
    const errors = (project: object) => parse({ projects: { 'acme-shop': { name: 'ACME Shop', ...project } } });

    expect(errors({ color: 'orange' })).toEqual({ errors: ['projects.acme-shop.color must be one of blue, green, amber, red, purple, teal, pink, gray.'] });

    for (const abbreviation of ['', 'A B', 'ABC']) {
      expect(errors({ abbreviation })).toEqual({ errors: ['projects.acme-shop.abbreviation must be one or two characters, without spaces.'] });
    }
  });
});

describe('the projects that may message a project', () => {
  it('reads their keys, which settings need not define, and refuses a value that is no key', () => {
    const read = (messagesFrom: unknown) => parse({ projects: { 'acme-shop': { name: 'ACME Shop', messagesFrom } } });

    expect(read(['home-lab'])).toMatchObject({ projects: { 'acme-shop': { messagesFrom: ['home-lab'] } } });
    expect(read(['Home lab'])).toEqual({ errors: ['projects.acme-shop.messagesFrom: "Home lab" is not a project\'s key. A key is lowercase letters, digits and hyphens.'] });
  });
});

describe("each settings entry's project", () => {
  it('reads the project of each source and schedule, and accepts one on each repository and playbook', () => {
    const settings = parse({
      projects: PROJECTS,
      repos: [{ name: 'acme/app', folder: 'D:/git/app', projectKey: 'acme-shop' }],
      playbooks: { 'dev:fix': { description: 'Fixes it.', template: 'Fix it.', projectKey: 'acme-shop' } },
      sources: { board: { kind: 'github', repository: 'acme/app', triagePlaybook: 'dev:fix', projectKey: 'acme-shop' } },
      schedules: { nightly: { playbook: 'dev:fix', repo: 'acme/app', projectKey: 'acme-shop' } },
    });

    expect(settings).toMatchObject({ sources: { board: { project: 'acme-shop', kind: 'github' } }, schedules: { nightly: { project: 'acme-shop', playbook: 'dev:fix' } } });
    // The source's own keys, which its kind checks, do not take the project.
    expect('sources' in settings && settings.sources['board']!.options).toEqual({});
  });

  it("leaves a source's own project key, such as a GitHub board's, to its kind", () => {
    const board = { owner: 'acme', number: 4 };
    const settings = parse({ projects: PROJECTS, sources: { board: { kind: 'github', project: board, projectKey: 'acme-shop' } } });

    expect('sources' in settings && [settings.sources['board']!.project, settings.sources['board']!.options]).toEqual(['acme-shop', { project: board }]);
  });

  it('refuses an entry of any kind that names no project, or one settings do not list', () => {
    expect(
      parse({
        projects: PROJECTS,
        repos: [{ name: 'acme/app', folder: 'D:/git/app' }],
        playbooks: { 'dev:fix': { description: 'Fixes it.', template: 'Fix it.', projectKey: 'gone' } },
        sources: { board: { kind: 'github', projectKey: 7 } },
        schedules: { nightly: { playbook: 'dev:fix', repo: 'acme/app' } },
      }),
    ).toEqual({
      errors: [
        'repos[0].projectKey must name a project of the project picker in Settings.',
        'playbooks.dev:fix.projectKey must name a project of the project picker in Settings.',
        'sources.board.projectKey must name a project of the project picker in Settings.',
        'schedules.nightly.projectKey must name a project of the project picker in Settings.',
      ],
    });
  });

  it("refuses a source's or schedule's repository or playbook in another project", () => {
    expect(
      parse({
        projects: PROJECTS,
        repos: [{ name: 'acme/app', folder: 'D:/git/app', projectKey: 'acme-shop' }],
        playbooks: { 'dev:fix': { description: 'Fixes it.', template: 'Fix it.', projectKey: 'acme-shop' } },
        sources: { board: { kind: 'github', repository: 'acme/app', triagePlaybook: 'dev:fix', projectKey: 'home-lab' } },
        schedules: { nightly: { playbook: 'dev:fix', repo: 'acme/app', projectKey: 'home-lab' } },
      }),
    ).toEqual({
      errors: [
        'sources.board.repository names acme/app, which is in project acme-shop, not home-lab.',
        'sources.board.triagePlaybook names dev:fix, which is in project acme-shop, not home-lab.',
        'schedules.nightly.repo names acme/app, which is in project acme-shop, not home-lab.',
        'schedules.nightly.playbook names dev:fix, which is in project acme-shop, not home-lab.',
      ],
    });
  });

  it("gives a source's tickets its project, else the first project for a source settings no longer name", () => {
    const settings = parse({ projects: PROJECTS, sources: { board: { kind: 'github', projectKey: 'home-lab' } } });

    expect('sources' in settings && [sourceProject(settings, 'board'), sourceProject(settings, 'retired')]).toEqual(['home-lab', 'acme-shop']);
  });
});

describe('autoStartOf', () => {
  it("takes sessions.autoStart, on by default, and while it is on the project's own switch, never the key an earlier version kept in the file", () => {
    const of = (value: unknown, project: string | null) => {
      const settings = parse(value);

      return 'errors' in settings ? settings : autoStartOf(settings, project, (key) => key !== 'off');
    };

    expect(of({ projects: PROJECTS }, 'acme-shop')).toBe(true);
    expect(of({ sessions: { autoStart: false }, projects: PROJECTS }, 'acme-shop')).toBe(false);
    expect(of({ sessions: { autoStart: false }, projects: { ...PROJECTS, 'acme-shop': { name: 'ACME Shop', autoStart: true } } }, 'acme-shop')).toBe(false);
    expect(of({ projects: { ...PROJECTS, 'acme-shop': { name: 'ACME Shop', autoStart: false } } }, 'acme-shop')).toBe(true);
    expect(of({ projects: PROJECTS }, 'off')).toBe(false);
    expect(of({ sessions: { autoStart: false } }, null)).toBe(false);
    expect(of({ projects: { 'acme-shop': { name: 'ACME Shop', autoStart: 'yes' } } }, 'acme-shop')).toEqual({ errors: ['projects.acme-shop.autoStart must be true or false.'] });
  });
});
