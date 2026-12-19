import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListRow, ProjectLook } from '../../list/listState.js';
import { PlaceChip, placeOf } from '../placeChip.js';
import type { PlaceSource, PlaceView } from '../placeChip.js';

const STOREFRONT: ProjectLook = { key: 'acme-storefront', name: 'ACME Storefront', color: 'teal', abbreviation: 'AS' };
const row = (patch: Partial<ListRow> = {}): ListRow => ({ project: 'acme-storefront', repo: { text: 'switchboard', title: 'switchboard' }, playbook: 'dev:fix-bug', ...patch }) as ListRow;
/** A row with no project and no repository, as an older server's, and a stand-in for a playbook. */
const BARE = { playbook: 'ad-hoc', standIn: true } as ListRow;
const source = (patch: Partial<PlaceSource> = {}): PlaceSource => ({
  machine: { name: 'studio-laptop', icon: 'laptop' },
  environments: 2,
  row: row({ shownProject: STOREFRONT }),
  look: (key) => ({ key, name: key === STOREFRONT.key ? STOREFRONT.name : key }),
  repos: [{ name: 'switchboard', folder: '~/git/switchboard' }],
  scope: { workItemId: 1, cwd: '~/git/switchboard.worktrees/ACME-101' },
  session: {},
  ...patch,
});

describe('placeOf', () => {
  it('names the environment while two or more run a checked project, and the project while several are checked', () => {
    const labels = (patch: Partial<PlaceSource>) => {
      const place = placeOf(source(patch));

      return place === null ? null : [place.environment, place.project];
    };

    expect(labels({})).toEqual(['studio-laptop', 'ACME Storefront']);
    expect(labels({ row: row() })).toEqual(['studio-laptop', null]);
    expect(labels({ environments: 1 })).toEqual([null, 'ACME Storefront']);
    expect(labels({ environments: 1, row: row() })).toBeNull();
  });

  it('lists the project, the repository with its folder, the folder and the playbook, each only with a value', () => {
    expect(placeOf(source())!.facts).toEqual({ project: STOREFRONT, repository: { name: 'switchboard', folder: '~/git/switchboard' }, folder: '~/git/switchboard.worktrees/ACME-101', playbook: 'dev:fix-bug' });
    // One project checked: the row names its project by key alone, which the details still show.
    expect(placeOf(source({ row: row() }))!.facts.project).toEqual({ key: 'acme-storefront', name: 'ACME Storefront' });
    // A row of an older server names no project; a stand-in for a playbook, an unknown repository and no folder show nothing.
    expect(placeOf(source({ row: BARE, repos: [], scope: { workItemId: 1, cwd: null } }))!.facts).toEqual({ project: null, repository: null, folder: null, playbook: null });
    expect(placeOf(source({ repos: [] }))!.facts.repository).toEqual({ name: 'switchboard', folder: null });
  });

  it('keeps the environment and the folder for a work item the list has no row of, and names nothing with one environment', () => {
    expect(placeOf(source({ row: null }))).toEqual({ machine: { name: 'studio-laptop', icon: 'laptop' }, environment: 'studio-laptop', project: null, facts: { project: null, repository: null, folder: '~/git/switchboard.worktrees/ACME-101', playbook: null } });
    expect(placeOf(source({ row: null, environments: 1 }))).toBeNull();
    // No work item shown: no chip.
    expect([placeOf(source({ scope: null })), placeOf(source({ scope: { workItemId: null, cwd: null } }))]).toEqual([null, null]);
  });

  it("shows the scope's folder only for the work item's current session, since it stays that session's while another shows", () => {
    const folder = (patch: Partial<PlaceSource>) => placeOf(source(patch))!.facts.folder;
    const cwd = '~/git/switchboard.worktrees/ACME-101';

    expect(folder({ scope: { workItemId: 1, cwd }, session: {} })).toBe(cwd);
    expect(folder({ scope: { workItemId: 1, cwd, earlier: true }, session: {} })).toBeNull();
    expect(folder({ scope: { workItemId: 1, cwd }, session: { parent: { id: 's1', name: 'Claude session s1' } } })).toBeNull();
    // No session yet: the scope's folder is the checkout.
    expect(folder({ scope: { workItemId: 1, cwd }, session: null })).toBeNull();
  });
});

describe('PlaceChip', () => {
  const hosts: HTMLElement[] = [];
  const view = (patch: Partial<PlaceView> = {}): PlaceView => ({ ...placeOf(source())!, ...patch });
  const draw = (shown: PlaceView): HTMLElement => {
    const host = document.body.appendChild(document.createElement('div'));

    hosts.push(host);
    act(() => render(<PlaceChip view={shown} />, host));
    return host;
  };

  /** The window as a desktop's or a phone's (`isPhone`). */
  const sized = (width: number, height: number): void => {
    vi.stubGlobal('innerWidth', width);
    vi.stubGlobal('screen', { width, height });
  };

  beforeEach(() => sized(1280, 900));
  afterEach(() => {
    vi.unstubAllGlobals();
    hosts.splice(0).forEach((host) => {
      act(() => render(null, host));
      host.remove();
    });
  });

  it("draws the environment's icon and one label of both names, with no project tile and no chevron, named for both", () => {
    const chip = draw(view()).querySelector<HTMLButtonElement>('button.place-chip')!;

    expect(chip.querySelector('.machine-icon')!.getAttribute('data-icon')).toBe('laptop');
    expect([...chip.querySelectorAll('.place-label > span')].map((one) => [one.className, one.textContent])).toEqual([['place-environment part-text', 'studio-laptop'], ['place-project', ' · ACME Storefront']]);
    expect(chip.querySelectorAll('.place-label')).toHaveLength(1);
    expect(chip.querySelector('.project-tile, .codicon-chevron-down')).toBeNull();
    expect([chip.getAttribute('aria-label'), chip.getAttribute('aria-haspopup'), chip.getAttribute('aria-expanded')]).toEqual(['Runs in studio-laptop · ACME Storefront', 'dialog', 'false']);
  });

  it('leaves out the label the page does not name, and names itself by the other', () => {
    const chip = draw(view({ environment: null })).querySelector<HTMLButtonElement>('button.place-chip')!;

    expect([...chip.querySelectorAll('.place-label > span')].map((one) => one.textContent)).toEqual(['ACME Storefront']);
    expect(chip.getAttribute('aria-label')).toBe('Runs in ACME Storefront');
  });

  it('opens its details as a dialog named Runs in, each fact only with a value, and closes them on Escape', () => {
    const host = draw(view({ facts: { project: STOREFRONT, repository: { name: 'switchboard', folder: '~/git/switchboard' }, folder: null, playbook: null } }));
    const chip = host.querySelector<HTMLButtonElement>('button.place-chip')!;

    expect(host.querySelector('.place-panel')).toBeNull();
    act(() => chip.click());

    const panel = host.querySelector<HTMLElement>('.place-panel')!;

    expect([panel.getAttribute('role'), panel.getAttribute('aria-label'), chip.getAttribute('aria-expanded')]).toEqual(['dialog', 'Runs in', 'true']);
    expect(host.querySelector('[role="menu"]')).toBeNull();
    expect([...panel.querySelectorAll('dt')].map((one) => one.textContent)).toEqual(['Environment', 'Project', 'Repository']);
    expect([...panel.querySelectorAll('dd')].map((one) => one.textContent)).toEqual(['studio-laptop', 'ASACME Storefront', 'switchboard~/git/switchboard']);

    act(() => void chip.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(host.querySelector('.place-panel')).toBeNull();
  });

  it('lists the folder with a copy button', () => {
    const host = draw(view());

    act(() => host.querySelector<HTMLButtonElement>('button.place-chip')!.click());

    const folder = host.querySelector<HTMLElement>('.place-folder')!;

    expect(folder.querySelector('code')!.textContent).toBe('~/git/switchboard.worktrees/ACME-101');
    expect(folder.querySelector('button[data-action="place-copy-folder"]')!.getAttribute('aria-label')).toBe('Copy folder');
  });

  it('opens a sheet titled Runs in on a phone, with the facts and no panel of its own', () => {
    sized(390, 844);

    const host = draw(view());

    act(() => host.querySelector<HTMLButtonElement>('button.place-chip')!.click());
    expect(document.querySelector('[role="dialog"] h2, [role="dialog"] .dialog-title')?.textContent).toBe('Runs in');
    expect(document.querySelector('.place-panel')).toBeNull();
    expect([...document.querySelectorAll('.place-facts dt')].map((one) => one.textContent)).toEqual(['Environment', 'Project', 'Repository', 'Folder', 'Playbook']);
  });
});
