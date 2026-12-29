import { render } from 'preact';
import { act } from 'preact/test-utils';
import { describe, expect, it } from 'vitest';
import type { WorktreeRow } from '@volant/shared/routes/worktreeRoutes';
import { TreeHandlersContext } from '../../files/repositoryTree.js';
import { RepositoriesSection, WorktreeChoiceContext } from '../../files/worktreeRow.js';
import type { WorktreeChoice } from '../../files/worktreeRow.js';
import type { EnvironmentChoice } from '../dialogEnvironment.js';
import type { Machine } from '../machineIcon.js';
import { EnvironmentPicker, EnvironmentsPicker } from '../dialogEnvironment.js';

const DESK: EnvironmentChoice = { address: 'https://desk.example.ts.net', name: 'desk', icon: 'monitor', local: true, reached: true };
const LAPTOP: EnvironmentChoice = { address: 'https://laptop.example.ts.net', name: 'laptop', icon: 'laptop', local: false, reached: true };
const BUILD: EnvironmentChoice = { address: 'https://build.example.ts.net', name: 'build-box', icon: 'server', local: false, reached: false };

describe('the environment picker', () => {
  const draw = (choices: readonly EnvironmentChoice[], shown: string) => {
    const host = document.createElement('div');
    const chosen: string[] = [];

    document.body.replaceChildren(host);
    act(() => render(<EnvironmentPicker choice={{ choices: () => choices, client: () => ({ environment: { address: shown } }) as never, choose: (address) => void chosen.push(address) }} />, host));
    return { host, chosen };
  };

  it('is not drawn with one environment', () => {
    expect(draw([DESK], DESK.address).host.innerHTML).toBe('');
  });

  it("shows the shown environment's icon and name with no label, and lists each, marking this computer and disabling one not reached", () => {
    const { host, chosen } = draw([DESK, LAPTOP, BUILD], LAPTOP.address);
    const button = host.querySelector<HTMLButtonElement>('[data-action="environment-switch"]')!;

    expect([button.textContent, button.querySelector('.machine-icon')?.getAttribute('data-icon')]).toEqual(['laptop', 'laptop']);
    act(() => button.click());

    const rows = [...host.querySelectorAll<HTMLButtonElement>('.environment-menu .menu-row')];

    expect(rows.map((one) => [one.querySelector('.title')?.textContent, one.querySelector('.menu-note')?.textContent ?? null, one.getAttribute('aria-checked'), one.disabled, one.querySelector('.machine-icon')?.getAttribute('data-icon')])).toEqual([
      ['desk', 'this computer', 'false', false, 'monitor'],
      ['laptop', null, 'true', false, 'laptop'],
      ['build-box', 'Not reachable', 'false', true, 'server'],
    ]);
    act(() => rows[0]!.click());
    expect(chosen).toEqual([DESK.address]);
  });
});

describe('the picker of several environments', () => {
  const OFFICE: EnvironmentChoice = { ...LAPTOP, address: 'https://office.example.ts.net', name: 'office', icon: 'building-2' };
  const draw = (choices: readonly EnvironmentChoice[], shown: readonly string[]) => {
    const host = document.createElement('div');
    const toggled: string[] = [];

    document.body.replaceChildren(host);
    act(() => render(<EnvironmentsPicker choices={choices} shown={shown} toggle={(address) => void toggled.push(address)} />, host));
    return { host, toggled, button: host.querySelector<HTMLButtonElement>('[data-action="environments-switch"]') };
  };

  it('is not drawn with one environment', () => {
    expect(draw([DESK], [DESK.address]).host.innerHTML).toBe('');
  });

  it('names the one shown, every reached one as All environments, else how many', () => {
    expect([draw([DESK, LAPTOP, OFFICE, BUILD], [LAPTOP.address]).button?.textContent, draw([DESK, LAPTOP, OFFICE, BUILD], [DESK.address, LAPTOP.address, OFFICE.address]).button?.textContent, draw([DESK, LAPTOP, OFFICE, BUILD], [DESK.address, OFFICE.address]).button?.textContent]).toEqual(['laptop', 'All environments', '2 environments']);
  });

  it('toggles each with its menu left open, disabling one not reached and the last one shown', () => {
    const { host, toggled, button } = draw([DESK, LAPTOP, BUILD], [LAPTOP.address]);

    act(() => button!.click());

    const rows = () => [...host.querySelectorAll<HTMLButtonElement>('.environment-menu .menu-row')];

    expect(rows().map((one) => [one.getAttribute('role'), one.getAttribute('aria-checked'), one.disabled, one.querySelector('.menu-note')?.textContent ?? null])).toEqual([
      ['menuitemcheckbox', 'false', false, 'this computer'],
      ['menuitemcheckbox', 'true', true, null],
      ['menuitemcheckbox', 'false', true, 'Not reachable'],
    ]);
    act(() => rows()[0]!.click());
    expect([toggled, host.querySelector('.environment-menu') !== null]).toEqual([[DESK.address], true]);
  });
});

describe('REPOSITORIES', () => {
  const row = (path: string): WorktreeRow => ({ path, name: path.split('/').at(-1)!, repo: 'orbit', branch: 'main', head: 'c'.repeat(40), upstream: null, ahead: null, behind: null, changed: 0, fresh: false, session: false, stamp: path });
  const draw = (machine: Machine | null) => {
    const host = document.createElement('div');
    const choice: WorktreeChoice = { rows: [row('/wt/a'), row('/wt/b')], selected: '/wt/a', machine, choose: () => {} };

    document.body.replaceChildren(host);
    act(() =>
      render(
        <TreeHandlersContext.Provider value={{ toggle: () => {} } as never}>
          <WorktreeChoiceContext.Provider value={choice}>
            <RepositoriesSection state={{ open: new Set(), closed: new Set(), query: '', text: false } as never} />
          </WorktreeChoiceContext.Provider>
        </TreeHandlersContext.Provider>,
        host,
      ),
    );
    return host.querySelector('[data-section="repos"] .tree-label')!;
  };

  it('names the machine that holds the work item while two or more run the project, and only then', () => {
    const named = draw({ name: 'laptop', icon: 'laptop' });

    expect([named.textContent, named.querySelector('.machine-icon')?.getAttribute('data-icon')]).toEqual(['REPOSITORIESlaptop', 'laptop']);
    expect(draw(null).textContent).toBe('REPOSITORIES');
  });
});
