import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'preact';
import { useState } from 'preact/hooks';
import { act } from 'preact/test-utils';
import type { ModelPreference, ModelProvider, ShownModel } from '@volant/shared/models';
import { ModelPicker, sourceNote } from '../modelPicker.js';
import type { ModelPickerProps, PermissionSection } from '../modelPicker.js';
import { READ_DELAY_MS } from '../../shell/readDelay.js';
import type { PickerHarness } from '../pickerRows.js';

const model = (harness: string, id: string, patch: Partial<ShownModel> = {}): ShownModel => ({
  harness, id, label: id, coding: null, efforts: [], speeds: [], isDefault: false, from: 'listed', hidden: false, via: 'sign-in', shown: true, rule: 'newest', ...patch,
});
const anthropic: ModelProvider = { id: 'anthropic', label: 'Anthropic' };
const openai: ModelProvider = { id: 'openai', label: 'OpenAI' };
const harness = (id: string, label: string, providers: ModelProvider[], models: ShownModel[]): PickerHarness => ({ id, mark: { id, label, icon: 'M0 0' }, list: { providers, models } });

const claude = harness('claude', 'Claude', [anthropic], [
  model('claude', 'claude-opus-5-5', { label: 'Opus 5.5', family: 'opus', provider: 'anthropic', model: 'opus-5.5', efforts: ['low', 'high'], defaultEffort: 'high', speeds: ['standard', 'fast'], speedLabels: { fast: 'Fast' }, isDefault: true }),
  model('claude', 'claude-opus-5-1', { label: 'Opus 5.1', family: 'opus', provider: 'anthropic', model: 'opus-5.1', shown: false, rule: 'older' }),
  model('claude', 'claude-sonnet-5', { label: 'Sonnet 5', family: 'sonnet', provider: 'anthropic' }),
]);
const codex = harness('codex', 'Codex', [openai, anthropic], [
  model('codex', 'gpt-6.2', { label: 'GPT 6.2', family: 'gpt', provider: 'openai', isDefault: true }),
  model('codex', 'cx-opus', { label: 'Opus 5.5', family: 'opus', provider: 'anthropic', model: 'opus-5.5', efforts: ['low', 'high'], defaultEffort: 'low' }),
]);

let host: HTMLElement;
let changes: ModelPreference[];

beforeEach(() => {
  // A desktop's width, where the list opens as a menu under the field.
  window.innerWidth = 1280;
  host = document.createElement('div');
  document.body.replaceChildren(host);
  changes = [];
});

afterEach(() => {
  act(() => render(null, host));
  vi.unstubAllGlobals();
});

/** The selector as a host keeps it: each change becomes its value. */
function Host({ start, ...props }: Omit<ModelPickerProps, 'value' | 'onChange'> & { start: ModelPreference }) {
  const [value, setValue] = useState(start);

  return (
    <ModelPicker
      {...props}
      value={value}
      onChange={(next) => {
        changes.push(next);
        setValue(next);
      }}
    />
  );
}

/** What a field inherits as Settings' choice for Claude, and Codex's for its segment. */
const BASE: ModelPreference = { harness: 'claude', model: { follow: 'opus' } };
const BASES: Record<string, ModelPreference> = { codex: { harness: 'codex', model: { id: 'gpt-6.2' } } };

const show = (props: Partial<Omit<ModelPickerProps, 'value' | 'onChange'>> & { start?: ModelPreference } = {}) =>
  act(() => render(<Host harnesses={[claude, codex]} base={BASE} bases={BASES} start={{}} {...props} />, host));
const click = (target: string | Element) => act(() => (typeof target === 'string' ? host.querySelector<HTMLElement>(target)! : (target as HTMLElement)).click());
const open = () => click('[data-action="model-picker"]');
const field = () => host.querySelector('[data-action="model-picker"]')!.textContent;
const menu = () => host.querySelector('.mp-menu');
const button = (text: string) => [...host.querySelectorAll<HTMLElement>('.mp-body button')].find((one) => (one.textContent?.trim() || one.getAttribute('aria-label')) === text)!;
const rows = () => [...host.querySelectorAll('.mp-row[data-model]')].map((one) => [one.getAttribute('data-model'), one.getAttribute('aria-checked') === 'true']);
const tabs = () => [...host.querySelectorAll('.mp-rail button')].map((one) => [one.getAttribute('data-harness'), one.getAttribute('aria-pressed')]);
const strip = () => [...host.querySelectorAll('.mp-level-label')].map((one) => one.textContent);
const title = () => host.querySelector('.mp-title')?.textContent;
const segments = (label: string) => [...host.querySelectorAll(`.mp-dots[aria-label="${label}"] button`)].map((one) => [one.getAttribute('aria-label'), one.getAttribute('aria-checked')]);
/** Speed's rows as [value, checked, name], read by opening its flyout and closing it again; null with no Speed button. */
const speedRows = (): string[][] | null => {
  if (host.querySelector('[data-action="speed-menu"]') === null) return null;
  click('[data-action="speed-menu"]');
  const rows = [...host.querySelectorAll('.mp-speed-flyout .mp-row')].map((one) => [one.getAttribute('data-value')!, one.getAttribute('aria-checked')!, one.textContent!]);
  click('[data-action="speed-menu"]');
  return rows;
};
const speed = () => speedRows()?.map(([value, checked]) => [value, checked]) ?? null;
/** Picks a speed from its flyout. */
const pickSpeed = (value: string) => {
  click('[data-action="speed-menu"]');
  click(`.mp-speed-flyout .mp-row[data-value="${value}"]`);
};
/** Every word the page shows or names for assistive technology and tooltips. */
const words = () => [document.body.textContent ?? '', ...[...document.body.querySelectorAll('[aria-label], [data-tip]')].flatMap((one) => [one.getAttribute('aria-label') ?? '', one.getAttribute('data-tip') ?? ''])].join(' ');

describe('ModelPicker', () => {
  it('names whose choice it is while no model is known here, as for a ticket not triaged yet, with no warning', () => {
    show({ base: {}, unresolved: 'Chosen by triage' });
    expect(field()).toBe('Chosen by triage');
    expect(host.querySelector('.mp-warn')).toBeNull();
  });

  it('closes as "Choose a model" with a warning while nothing names a model and the harness has listed its models', () => {
    show({ base: null, start: { harness: 'claude' } });
    expect(field()).toBe('Choose a model in Claude');
    expect(host.querySelector('.mp-warn')?.getAttribute('data-tip')).toBe('No model is chosen');
  });

  it("opens on a rail button per harness, the inherited one shown, then that harness's name and its shown models alone, the one it runs checked", () => {
    show();
    // The inherited choice reads as the model and the effort it runs at, the model's listed one where it sets none.
    expect(field()).toBe('Opus 5.5 · High in Claude');
    expect(menu()).toBeNull();
    open();

    expect(tabs()).toEqual([['claude', 'true'], ['codex', 'false']]);
    // The rail shows each harness's mark alone, its name as the tooltip; the heading names the shown one, with no status.
    expect([...host.querySelectorAll('.mp-rail button')].map((one) => [one.textContent, one.getAttribute('data-tip')])).toEqual([['', 'Claude'], ['', 'Codex']]);
    expect(title()).toBe('Claude');
    expect(host.querySelector('.mp-head')).toBeNull();
    // A hidden model (Opus 5.1) is Settings' to show.
    expect(rows()).toEqual([['claude-opus-5-5', true], ['claude-sonnet-5', false]]);
    expect(segments('Effort')).toEqual([['Low', 'false'], ['High', 'true']]);
    // The list is sized for the harness with the most shown models, whichever harness shows.
    const sized = () => [(host.querySelector('.mp-top') as HTMLElement).style.getPropertyValue('--mp-models'), (host.querySelector('.mp-top') as HTMLElement).style.getPropertyValue('--mp-rails')];
    const most = sized();
    click('.mp-rail button[data-harness="codex"]');
    expect(sized()).toEqual(most);
    expect(Number(most[0])).toBe(Math.max(2, rows().length));
    expect(most[1]).toBe('2');
  });

  it('never says "default", closed or open, in a field, a scoped card, a chip or a phone sheet', () => {
    const shapes: Array<Parameters<typeof show>[0]> = [{}, { scope: 'codex', base: null, start: { model: { id: 'gpt-6.2' } } }, { variant: 'chip' }, { base: { harness: 'claude', model: { follow: 'opus' }, effort: 'low' }, start: { effort: 'high' } }];

    for (const shape of shapes) {
      show(shape);
      expect(words()).not.toMatch(/default/i);
      open();
      expect(words()).not.toMatch(/default/i);
      click('[data-action="model-picker"]');
      act(() => render(null, host));
    }

    vi.stubGlobal('screen', { width: 390, height: 844 });
    window.innerWidth = 390;
    show();
    open();
    expect(host.querySelector('.mp-sheet')).not.toBeNull();
    expect(words()).not.toMatch(/default/i);
  });

  it('falls to the model\'s listed effort where the inherited one does not apply, a dot always filled', () => {
    show({ base: { harness: 'claude', model: { follow: 'opus' }, effort: 'xhigh' } });
    expect(field()).toBe('Opus 5.5 · High in Claude');
    open();
    expect(segments('Effort')).toEqual([['Low', 'false'], ['High', 'true']]);
  });

  it('picks a model, following its family while it is the newest, and stays open; picking the inherited model stores it', () => {
    show();
    open();
    click('.mp-row[data-model="claude-opus-5-5"]');
    // The inherited model is an actual pick: it stores.
    expect(changes).toEqual([{ harness: 'claude', model: { follow: 'opus' } }]);
    expect(menu()).not.toBeNull();
    click('.mp-row[data-model="claude-sonnet-5"]');
    expect(changes.at(-1)).toEqual({ harness: 'claude', model: { follow: 'sonnet' } });
    expect(menu()).not.toBeNull();
    expect(field()).toBe('Sonnet 5 in Claude');
    expect(rows()).toEqual([['claude-opus-5-5', false], ['claude-sonnet-5', true]]);
    // The model already stored changes nothing.
    click('.mp-row[data-model="claude-sonnet-5"]');
    expect(changes).toHaveLength(2);
    expect(menu()).not.toBeNull();
  });

  it("makes a harness the choice's from its rail button, with the model it runs there, and picks there, storing the harness and model", () => {
    const tab = vi.fn();

    show({ onTab: tab });
    open();
    click('.mp-rail [data-harness="codex"]');

    expect(tab).toHaveBeenCalledWith('codex');
    expect(title()).toBe('Codex');
    expect([...host.querySelectorAll('.mp-group')].map((one) => [one.getAttribute('aria-label'), one.querySelector('.mp-head')])).toEqual([['OpenAI', null], ['Anthropic', null]]);
    // A rail press selects the harness with the model it runs there, which the field shows at once.
    expect(rows()).toEqual([['gpt-6.2', true], ['cx-opus', false]]);
    expect(changes).toEqual([{ harness: 'codex', model: { id: 'gpt-6.2' } }]);
    expect(field()).toBe('GPT 6.2 in Codex');
    expect(host.querySelector('.mp-body.mp-browsing')).toBeNull();
    // Pressing the choice's own harness again changes nothing.
    click('.mp-rail [data-harness="codex"]');
    expect(changes).toHaveLength(1);
    click('.mp-row[data-model="cx-opus"]');
    expect(changes.at(-1)).toEqual({ harness: 'codex', model: { follow: 'opus' } });
  });

  it("selects the permission modes of the harness a rail press selects, as a draft's host offers only the choice's", () => {
    const modes = (harness: string): PermissionSection => ({ harness, choices: [{ value: 'auto', label: 'Auto', icon: 'sparkle' }], chosen: 'auto', pick: () => {} });
    // A draft's host offers the modes of its choice's harness alone.
    function Draft() {
      const [value, setValue] = useState<ModelPreference>({ harness: 'codex', model: { id: 'gpt-6.2' } });

      return <ModelPicker harnesses={[claude, codex]} base={null} bases={{ ...BASES, claude: BASE }} value={value} variant="chip" permission={modes(value.harness!)} onChange={setValue} />;
    }

    act(() => render(<Draft />, host));
    open();
    click('.mp-rail [data-harness="claude"]');
    expect([title(), rows(), field()]).toEqual(['Claude', [['claude-opus-5-5', true], ['claude-sonnet-5', false]], 'Opus 5.5 · High']);
    expect(host.querySelector('[data-action="permission-menu"]')?.textContent).toBe('Auto');
  });

  it('only shows a harness whose list takes no pick, that has no model to run there, or that refuses that model', () => {
    for (const shape of [{ harnesses: [claude, { ...codex, blocked: 'Codex cannot resume it.' }] }, { bases: {} }, { bases: { codex: { harness: 'codex', model: { follow: 'gone' } } } }, { harnesses: [claude, { ...codex, refuses: { 'gpt-6.2': 'Too large.' } }] }]) {
      changes = [];
      show(shape);
      open();
      click('.mp-rail [data-harness="codex"]');
      expect([title(), changes, host.querySelector('.mp-body.mp-browsing') !== null]).toEqual(['Codex', [], true]);
      click('[data-action="model-picker"]');
      act(() => render(null, host));
    }
  });

  it('shows Effort under the models on one line with its value and a dot per effort, and Speed in the bar as Standard | Fast', () => {
    show({ start: { harness: 'claude', model: { follow: 'opus' } } });
    open();

    expect(strip()).toEqual(['Effort (High)']);
    expect(segments('Effort')).toEqual([['Low', 'false'], ['High', 'true']]);
    expect(speed()).toEqual([['standard', 'true'], ['fast', 'false']]);
    expect(speedRows()!.map(([, , name]) => name)).toEqual(['Standard', 'Fast']);
    // At rest the button shows the chosen speed alone.
    expect(host.querySelector('[data-action="speed-menu"]')!.getAttribute('aria-label')).toBe('Speed: Standard');
    // No host permission modes: the bar holds Speed alone.
    expect(host.querySelector('[data-action="permission-menu"]')).toBeNull();
    // The track runs from the first dot through the chosen one.
    const track = () => [...host.querySelectorAll('.mp-dots[aria-label="Effort"] button')].map((one) => one.className);
    expect(track()).toEqual(['in first', 'in on']);
    click(button('Low'));
    expect(track()).toEqual(['in first on', '']);
    expect(changes.at(-1)).toEqual({ harness: 'claude', model: { follow: 'opus' }, effort: 'low' });
    // A level leaves the list open.
    expect(menu()).not.toBeNull();
    click(button('High'));
    expect(changes.at(-1)).toEqual({ harness: 'claude', model: { follow: 'opus' }, effort: 'high' });
    pickSpeed('fast');
    expect(host.querySelector('.mp-speed-flyout')).toBeNull();
    expect(changes.at(-1)).toEqual({ harness: 'claude', model: { follow: 'opus' }, effort: 'high', speed: 'fast' });
    expect(speed()).toEqual([['standard', 'false'], ['fast', 'true']]);
    // Left and Right step the dots.
    act(() => void host.querySelector('.mp-dots')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })));
    expect(changes.at(-1)).toEqual({ harness: 'claude', model: { follow: 'opus' }, effort: 'low', speed: 'fast' });
    expect(field()).toBe('Opus 5.5 · Low · Fast in Claude');
    // Tab and Esc pass on: Tab leaves the dots, and Esc closes the list.
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });

    host.querySelector('.mp-dots')!.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(false);
    act(() => void host.querySelector('.mp-dots')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(menu()).toBeNull();
  });

  it('offers Low, Medium and High only, the levels above High with extreme effort levels shown, and keeps a hidden level that runs until effort is picked', () => {
    const scaled = harness('claude', 'Claude', [anthropic], [model('claude', 'big', { label: 'Big', efforts: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'medium' })]);

    show({ harnesses: [scaled], base: null, start: { harness: 'claude', model: { id: 'big' }, effort: 'max' } });
    open();
    expect(segments('Effort').map(([label]) => label)).toEqual(['Low', 'Medium', 'High', 'Max']);
    // A speed or permission pick keeps it; picking effort itself drops it from the dots.
    click(button('High'));
    expect(segments('Effort').map(([label]) => label)).toEqual(['Low', 'Medium', 'High']);
    act(() => render(null, host));
    show({ harnesses: [scaled], base: null, start: { harness: 'claude', model: { id: 'big' } }, extremeEffort: true });
    open();
    expect(segments('Effort').map(([label]) => label)).toEqual(['Low', 'Medium', 'High', 'Extra high', 'Max']);
  });

  it('stores the inherited effort when its filled dot is pressed, and a level already stored changes nothing', () => {
    show({ base: { harness: 'claude', model: { follow: 'opus' }, effort: 'low' } });
    open();
    expect(segments('Effort')).toEqual([['Low', 'true'], ['High', 'false']]);
    click(button('Low'));
    // An effort beside an inherited model keeps following the inherited harness.
    expect(changes).toEqual([{ effort: 'low' }]);
    click(button('Low'));
    expect(changes).toHaveLength(1);
    click(button('High'));
    expect(changes.at(-1)).toEqual({ effort: 'high' });
  });

  it("leads the list with where an inherited value comes from, and the operator's choice with Reset, which returns it to inheriting", () => {
    function Sourced() {
      const [value, setValue] = useState<ModelPreference>({});
      const set = (next: ModelPreference) => {
        changes.push(next);
        setValue(next);
      };

      return <ModelPicker harnesses={[claude, codex]} base={BASE} bases={BASES} value={value} note={sourceNote('From Models and harnesses', value, () => set({}))} onChange={set} />;
    }

    act(() => render(<Sourced />, host));
    open();
    expect(host.querySelector('.mp-lead')?.textContent).toBe('From Models and harnesses');
    click('.mp-rail [data-harness="codex"]');
    click('.mp-row[data-model="gpt-6.2"]');
    expect(host.querySelector('.mp-lead')?.textContent).toBe('Your choiceReset');
    click('[data-action="model-reset"]');
    expect(changes.at(-1)).toEqual({});
    expect(host.querySelector('.mp-lead')?.textContent).toBe('From Models and harnesses');
    expect(field()).toBe('Opus 5.5 · High in Claude');
    // Reset shows the harness the choice returned to, its checked model focused in place of the Reset that went.
    expect(title()).toBe('Claude');
    expect(document.activeElement?.getAttribute('data-model')).toBe('claude-opus-5-5');
    // A choice in the harness Reset returns to, with another harness browsed: Reset shows that harness again too.
    click('.mp-row[data-model="claude-sonnet-5"]');
    click('.mp-rail [data-harness="codex"]');
    expect(title()).toBe('Codex');
    click('[data-action="model-reset"]');
    expect([changes.at(-1), title(), document.activeElement?.getAttribute('data-model')]).toEqual([{}, 'Claude', 'claude-opus-5-5']);
  });

  it("selects another harness at the levels it runs with there, not the levels chosen in another", () => {
    show({ start: { harness: 'claude', model: { id: 'claude-opus-5-5' }, effort: 'high' }, bases: { codex: { harness: 'codex', model: { id: 'cx-opus' } } } });
    open();
    click('.mp-rail [data-harness="codex"]');
    expect(rows()).toEqual([['gpt-6.2', false], ['cx-opus', true]]);
    expect([changes.at(-1), strip()]).toEqual([{ harness: 'codex', model: { id: 'cx-opus' } }, ['Effort (Low)']]);
  });

  it("browsing back from a waiting handoff to the chip's own harness shows what runs there, and picking its model keeps its non-default effort and speed", () => {
    // The chip's value is a handoff to Codex; its own harness, Claude, runs Opus 5.5 at Low effort and Fast.
    const runs: ModelPreference = { harness: 'claude', model: { id: 'claude-opus-5-5' }, effort: 'low', speed: 'fast' };

    show({ variant: 'chip', base: null, start: { harness: 'codex', model: { id: 'gpt-6.2' } }, bases: { codex: BASES['codex']!, claude: runs } });
    open();
    click('.mp-rail [data-harness="claude"]');
    expect(rows()).toEqual([['claude-opus-5-5', true], ['claude-sonnet-5', false]]);
    click('.mp-row[data-model="claude-opus-5-5"]');
    expect(changes.at(-1)).toMatchObject({ harness: 'claude', effort: 'low', speed: 'fast' });
  });

  it('scoped to one harness, shows no rail, and stores each pick', () => {
    show({ scope: 'codex', base: null, start: { model: { id: 'cx-opus' } } });
    open();

    expect(host.querySelector('.mp-rail')).toBeNull();
    expect(rows()).toEqual([['gpt-6.2', false], ['cx-opus', true]]);
    click('.mp-row[data-model="gpt-6.2"]');
    expect(changes).toEqual([{ harness: 'codex', model: { follow: 'gpt' } }]);
    expect(field()).toBe('GPT 6.2');
  });

  it('opens as a sheet on a phone with no Done, which its × closes and a pick leaves open', () => {
    vi.stubGlobal('screen', { width: 390, height: 844 });
    window.innerWidth = 390;
    show();
    open();

    expect(menu()).toBeNull();
    expect(host.querySelector('.dialog.mp-sheet .dialog-title')?.textContent).toBe('Model and harness');
    expect(host.querySelector('.mp-sheet .mp-row[data-model="claude-sonnet-5"]')).not.toBeNull();
    // The sheet starts on the checked row; Up and Down move between rows, and Enter picks one.
    expect(document.activeElement?.getAttribute('data-model')).toBe('claude-opus-5-5');
    act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })));
    expect(document.activeElement?.getAttribute('data-model')).toBe('claude-sonnet-5');
    act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    expect(changes).toEqual([{ harness: 'claude', model: { follow: 'sonnet' } }]);
    changes.length = 0;
    expect([...host.querySelectorAll('.mp-sheet button')].some((one) => one.textContent === 'Done')).toBe(false);
    click('.mp-sheet .dialog-close');
    expect(host.querySelector('.mp-sheet')).toBeNull();
    open();
    click('.mp-row[data-model="claude-opus-5-5"]');
    expect(changes).toEqual([{ harness: 'claude', model: { follow: 'opus' } }]);
    expect(host.querySelector('.mp-sheet')).not.toBeNull();
  });

  it("shows a harness that cannot be chosen as a disabled rail button, and a model it refuses as a disabled row, each saying why", () => {
    show({ harnesses: [{ ...claude, refuses: { 'claude-sonnet-5': 'About 900k tokens; Sonnet 5 takes 200k.' } }, { ...codex, unavailable: 'Codex is signed out.' }] });
    open();

    expect(host.querySelector('.mp-rail [data-harness="codex"]')?.getAttribute('data-tip')).toBe('Codex is signed out.');
    expect(host.querySelector('.mp-rail [data-harness="codex"]')?.getAttribute('aria-disabled')).toBe('true');
    // Pressed, it stays on Claude and says why at the head of the list, as a phone shows no tooltip.
    click('.mp-rail [data-harness="codex"]');
    expect([host.querySelector('.mp-why')?.textContent, tabs()]).toEqual(['Codex is signed out.', [['claude', 'true'], ['codex', 'false']]]);
    expect(host.querySelector('.mp-row[data-model="claude-sonnet-5"]')?.getAttribute('data-tip')).toBe('About 900k tokens; Sonnet 5 takes 200k.');
    click('.mp-row[data-model="claude-sonnet-5"]');
    expect([host.querySelector('.mp-why')?.textContent, changes]).toEqual(['About 900k tokens; Sonnet 5 takes 200k.', []]);
  });
});

describe("ModelPicker as a running session's chip", () => {
  const chip = { variant: 'chip' as const, base: null, start: { harness: 'claude', model: { id: 'claude-opus-5-5' } } };

  it('reads as plain text, its mark and model with no chevron, while a form field keeps its chevron', () => {
    show(chip);
    expect(host.querySelector('.mp-chip-field .mp-mark')).not.toBeNull();
    expect(host.querySelector('.mp-chip-field [class*="codicon-chevron"]')).toBeNull();
    show({});
    expect(host.querySelector('.mp-field [class*="codicon-chevron"]')).not.toBeNull();
  });

  it('reads a switch that waits as its new model alone, and leads its list with the note the host gives', () => {
    show({ ...chip, note: <span class="waits">Switching from the next turn.</span>, start: { harness: 'claude', model: { id: 'claude-opus-5-5' }, effort: 'low' } });
    expect(field()).toBe('Opus 5.5 · Low');
    // The model, then the effort as one smaller part that wraps under it where the row is short.
    expect([...host.querySelectorAll('.mp-chip-field .part-line > *')].map((one) => one.textContent)).toEqual(['Opus 5.5', ' · Low']);
    open();
    expect(host.querySelector('.mp-lead .waits')?.textContent).toBe('Switching from the next turn.');
  });

  it('opens while frozen, as during a turn, leading the list with why and taking no pick, with no mark on the closed field', () => {
    show({ ...chip, frozen: 'Locked until this turn ends or you stop the turn.', start: { harness: 'claude', model: { id: 'claude-opus-5-5' }, effort: 'high' } });
    expect(field()).toBe('Opus 5.5 · High');
    open();
    expect(host.querySelector('.mp-frozen')?.textContent).toBe('Locked until this turn ends or you stop the turn.');
    expect(host.querySelector('.mp-row[data-model="claude-sonnet-5"]')?.getAttribute('aria-disabled')).toBe('true');
    click('.mp-row[data-model="claude-sonnet-5"]');
    click(button('Low'));
    expect(changes).toEqual([]);
    expect(host.querySelector('.mp-row .codicon-loading, .mp-level .mp-spin')).toBeNull();
  });

  it('during a turn shows only the harness of the choice and takes no pick in the rail or the bar, its warning box ending the models above the bar', () => {
    const pick = vi.fn();
    const modes: PermissionSection = { harness: 'claude', choices: [{ value: 'auto', label: 'Auto', icon: 'sparkle' }, { value: 'acceptEdits', label: 'Accept edits', icon: 'edit' }], chosen: 'auto', pick };

    show({ ...chip, permission: modes, frozen: 'Locked until this turn ends or you stop the turn.' });
    open();
    // The box is the models' last line, and the bar follows the models.
    expect(host.querySelector('.mp-main')?.lastElementChild?.className).toBe('mp-frozen');
    expect(host.querySelector('.mp-body')?.lastElementChild?.className).toBe('mp-foot');
    expect([...host.querySelectorAll<HTMLButtonElement>('[data-action="speed-menu"], [data-action="permission-menu"]')].map((one) => one.disabled)).toEqual([true, true]);
    click('[data-action="permission-menu"]');
    expect(host.querySelector('.mp-flyout')).toBeNull();
    const codex = host.querySelector('.mp-rail [data-harness="codex"]');
    expect([codex?.getAttribute('aria-disabled'), codex?.getAttribute('data-tip')]).toEqual(['true', 'Locked until this turn ends or you stop the turn.']);
    click('.mp-rail [data-harness="codex"]');
    expect(title()).toBe('Claude');
    expect([changes, pick.mock.calls]).toEqual([[], []]);
  });

  it('is a plain label while nothing can be chosen, its reason the tooltip, opening nothing', () => {
    show({ ...chip, readOnly: 'When you reply, Volant Code will resume this session on Opus 5.5.', warning: 'Refused.' });
    expect(host.querySelector('button[data-action="model-picker"]')).toBeNull();
    expect(host.querySelector('.mp-label')?.getAttribute('data-tip')).toBe('When you reply, Volant Code will resume this session on Opus 5.5.');
    expect(host.querySelector('.mp-warn')?.getAttribute('data-tip')).toBe('Refused.');
    click('[data-action="model-picker"]');
    expect(menu()).toBeNull();
  });

  it("hands a pick in another harness to the host, staying open, and shows a choice the host holds tinted, with the shield of its harness's held mode", () => {
    const codexModes: PermissionSection = { harness: 'codex', choices: [{ value: 'auto', label: 'Auto', icon: 'sparkle' }, { value: 'bypassPermissions', label: 'Bypass permissions', icon: 'shield', bypass: true }], chosen: 'bypassPermissions', pick: () => {} };
    const claudeModes: PermissionSection = { harness: 'claude', choices: [{ value: 'auto', label: 'Auto', icon: 'sparkle' }], chosen: 'auto', pick: () => {} };

    show({ ...chip, permission: [claudeModes, codexModes] });
    open();
    click('.mp-rail [data-harness="codex"]');
    // The bar shows the modes of the harness the rail selects.
    expect(host.querySelector('[data-action="permission-menu"]')?.textContent).toBe('Bypass permissions');
    click('.mp-row[data-model="cx-opus"]');
    expect(changes).toEqual([{ harness: 'codex', model: { id: 'gpt-6.2' } }, { harness: 'codex', model: { follow: 'opus' } }]);
    expect(menu()).not.toBeNull();
    expect(host.querySelector('.mp-chip-field.mp-held')).toBeNull();
    show({ ...chip, permission: [claudeModes, codexModes], held: true, start: { harness: 'codex', model: { follow: 'opus' } } });
    expect(host.querySelector('.mp-chip-field.mp-held')).not.toBeNull();
    expect(host.querySelector('.mp-chip-field .mp-bypass')?.getAttribute('aria-label')).toBe('Permission mode: Bypass permissions');
    // The shield goes with the effort, so it wraps under the model with them and never ends the chip apart from its text.
    expect(host.querySelector('.mp-chip-field .part-line > .mp-levels > .mp-bypass')).not.toBeNull();
  });

  it('keeps one 300 ms timer across label refinements under the same readingKey, and resets only for a new readingKey', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    show({ variant: 'chip', harnesses: [], base: null, start: {}, disabled: true, reading: 'Reading harnesses…', readingKey: 'w1' });
    expect(field()).toBe('');

    act(() => void vi.advanceTimersByTime(200));
    // Refining the label under the same readingKey at 200 ms does not restart the 300 ms wait.
    show({ variant: 'chip', harnesses: [], base: null, start: {}, disabled: true, reading: 'Reading how the session starts…', readingKey: 'w1' });
    expect(field()).toBe('');

    act(() => void vi.advanceTimersByTime(READ_DELAY_MS - 200));
    expect(field()).toBe('Reading how the session starts…');
    // A shown spinner stays when the label changes under the same readingKey.
    show({ variant: 'chip', harnesses: [], base: null, start: {}, disabled: true, reading: 'Reading harnesses…', readingKey: 'w1' });
    expect(field()).toBe('Reading harnesses…');

    // Switching to another target resets the timer without flashing the new label early.
    show({ variant: 'chip', harnesses: [], base: null, start: {}, disabled: true, reading: 'Reading laptop…', readingKey: 'env-b' });
    expect(field()).toBe('');
    act(() => void vi.advanceTimersByTime(READ_DELAY_MS));
    expect(field()).toBe('Reading laptop…');
    vi.useRealTimers();
  });
});

describe("ModelPicker's permission modes", () => {
  const chip = { variant: 'chip' as const, base: null, start: { harness: 'claude', model: { id: 'claude-opus-5-5' } } };
  const flyout = () => host.querySelector('.mp-flyout');
  const modeRows = () => [...host.querySelectorAll('[data-action="permission-mode"]')].map((one) => [one.getAttribute('data-mode'), one.textContent, one.getAttribute('aria-checked'), one.classList.contains('warn')]);
  const modeButton = () => host.querySelector<HTMLButtonElement>('[data-action="permission-menu"]')!;
  const key = (target: Element, name: string) => act(() => void target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })));
  let picks: string[];
  /** A host's modes: each mode, Bypass permissions last. */
  const section = (chosen: string | null, patch: Partial<PermissionSection> = {}): PermissionSection => ({
    harness: 'claude',
    choices: [{ value: 'acceptEdits', label: 'Accept edits', icon: 'edit' }, { value: 'auto', label: 'Auto', icon: 'sparkle' }, { value: 'bypassPermissions', label: 'Bypass permissions', icon: 'shield', bypass: true }],
    chosen,
    pick: (mode) => void picks.push(mode),
    ...patch,
  });

  beforeEach(() => {
    picks = [];
  });

  it('puts the mode at the bar\'s right, which opens a flyout above it of a row per mode, the chosen one checked and Bypass permissions in the warning color', () => {
    show({ ...chip, permission: section('acceptEdits') });
    open();
    // Speed at the bar's left, the mode's button at its right.
    expect([...host.querySelector('.mp-foot')!.children].map((one) => one.className)).toEqual(['mp-mode-button mp-speed-button', 'mp-mode-button']);
    expect([modeButton().textContent, modeButton().querySelector('.codicon-edit') !== null, modeButton().getAttribute('aria-expanded')]).toEqual(['Accept edits', true, 'false']);
    click(modeButton());
    expect(host.querySelector('.mp-flyout-title')?.textContent).toBe('Permissions');
    expect(modeRows()).toEqual([['acceptEdits', 'Accept edits', 'true', false], ['auto', 'Auto', 'false', false], ['bypassPermissions', 'Bypass permissions', 'false', true]]);
    // Picking applies it and closes the flyout, the list staying open.
    click('[data-action="permission-mode"][data-mode="auto"]');
    expect([picks, flyout(), menu() !== null]).toEqual([['auto'], null, true]);
  });

  it('marks Bypass permissions on the button with the warning color and its shield, as the closed chip does', () => {
    show({ ...chip, permission: section('bypassPermissions') });
    expect(host.querySelector('.mp-chip-field .mp-bypass')).not.toBeNull();
    open();
    expect([modeButton().classList.contains('warn'), modeButton().querySelector('.mp-shield') !== null, modeButton().textContent]).toEqual([true, true, 'Bypass permissions']);
  });

  it('closes the flyout before the list on Esc, and on a press elsewhere, which still acts on what it pressed', async () => {
    show({ ...chip, permission: section('auto') });
    open();
    click(modeButton());
    // The flyout opens on the chosen mode, and Up and Down stay in it.
    expect(document.activeElement?.getAttribute('data-mode')).toBe('auto');
    key(document.activeElement!, 'ArrowDown');
    expect(document.activeElement?.getAttribute('data-mode')).toBe('bypassPermissions');
    key(document.activeElement!, 'ArrowDown');
    expect(document.activeElement?.getAttribute('data-mode')).toBe('bypassPermissions');
    key(document.activeElement!, 'Escape');
    expect([flyout(), menu() !== null, document.activeElement]).toEqual([null, true, modeButton()]);
    click(modeButton());
    const press = (target: Element, then?: () => void) => {
      act(() => void target.dispatchEvent(new Event('pointerdown', { bubbles: true })));
      act(() => void target.dispatchEvent(new Event('pointerup', { bubbles: true })));
      then?.();
    };

    press(host.querySelector('.mp-title')!);
    await new Promise((done) => setTimeout(done));
    expect([flyout(), menu() !== null]).toEqual([null, true]);
    // A press on a model row under the open flyout closes the flyout and picks the model.
    click(modeButton());
    const row = host.querySelector<HTMLElement>('.mp-row[data-model="claude-sonnet-5"]')!;
    press(row, () => click(row));
    expect([flyout(), changes.length]).toEqual([null, 1]);
    // A press outside the whole list closes both.
    if (menu() === null) open();
    click(modeButton());
    press(document.body, () => click(document.body));
    await new Promise((done) => setTimeout(done));
    expect([flyout(), menu()]).toEqual([null, null]);
    open();
    key(modeButton(), 'Escape');
    expect(menu()).toBeNull();
  });

  it('acts on a tap beside the open flyout in the phone\'s sheet: a row picks, and × and the backdrop close the sheet', () => {
    vi.stubGlobal('screen', { width: 390, height: 844 });
    window.innerWidth = 390;
    show({ ...chip, permission: section('auto') });
    const tap = (target: Element): void => {
      act(() => void target.dispatchEvent(new Event('pointerdown', { bubbles: true })));
      act(() => void target.dispatchEvent(new Event('pointerup', { bubbles: true })));
      click(target as HTMLElement);
    };

    open();
    click(modeButton());
    expect(flyout()).not.toBeNull();
    tap(host.querySelector('.mp-row[data-model="claude-sonnet-5"]')!);
    expect([flyout(), changes.length]).toEqual([null, 1]);

    for (const target of ['.mp-sheet .dialog-close', '.dialog-backdrop']) {
      if (host.querySelector('.mp-sheet') === null) open();
      click(modeButton());
      expect(flyout(), target).not.toBeNull();
      tap(host.querySelector(target)!);
      expect(host.querySelector('.mp-sheet'), target).toBeNull();
    }
  });

  it('shows why no mode can be picked in the flyout, its rows taking no pick', () => {
    show({ ...chip, permission: section('auto', { blocked: 'Codex changes its mode only between turns.' }) });
    open();
    click(modeButton());
    expect(flyout()?.querySelector('.mp-note')?.textContent).toBe('Codex changes its mode only between turns.');
    click('[data-action="permission-mode"][data-mode="acceptEdits"]');
    expect(picks).toEqual([]);
  });

  it('has no bar while the list shows a harness without its modes and a model without a Fast tier', () => {
    show({ ...chip, permission: section(null) });
    open();
    click('.mp-rail [data-harness="codex"]');
    expect(host.querySelector('.mp-foot')).toBeNull();
  });
});
