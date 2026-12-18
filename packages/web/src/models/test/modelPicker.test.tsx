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
/** The bar's Speed: each tier's value, pressed or not; null without one. */
const speed = () => (host.querySelector('.mp-speed') === null ? null : [...host.querySelectorAll('.mp-speed button')].map((one) => [one.getAttribute('data-value'), one.getAttribute('aria-checked')]));
const fast = '.mp-speed button[data-value="fast"]';
/** Every word the page shows or names for assistive technology and tooltips. */
const words = () => [document.body.textContent ?? '', ...[...document.body.querySelectorAll('[aria-label], [data-tip]')].flatMap((one) => [one.getAttribute('aria-label') ?? '', one.getAttribute('data-tip') ?? ''])].join(' ');

describe('ModelPicker', () => {
  it('names whose choice it is while no model is known here, as a start another environment decides, with no warning', () => {
    show({ base: {}, unresolved: 'Set by fix-bug in laptop' });
    expect(field()).toBe('Set by fix-bug in laptop');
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

  it('picks a model, following its family while it is the newest, and closes, as a chat app\'s model menu does; picking the inherited model stores it', () => {
    show();
    open();
    click('.mp-row[data-model="claude-opus-5-5"]');
    // The inherited model is an actual pick: it stores.
    expect(changes).toEqual([{ harness: 'claude', model: { follow: 'opus' } }]);
    expect(menu()).toBeNull();
    open();
    click('.mp-row[data-model="claude-sonnet-5"]');
    expect(changes.at(-1)).toEqual({ harness: 'claude', model: { follow: 'sonnet' } });
    expect(menu()).toBeNull();
    expect(field()).toBe('Sonnet 5 in Claude');
    open();
    expect(rows()).toEqual([['claude-opus-5-5', false], ['claude-sonnet-5', true]]);
    // The model already stored changes nothing and closes the list.
    click('.mp-row[data-model="claude-sonnet-5"]');
    expect(changes).toHaveLength(2);
    expect(menu()).toBeNull();
  });

  it("shows another harness's models from its rail button and picks there, storing the harness and model", () => {
    const tab = vi.fn();

    show({ onTab: tab });
    open();
    click('.mp-rail [data-harness="codex"]');

    expect(tab).toHaveBeenCalledWith('codex');
    expect(title()).toBe('Codex');
    expect([...host.querySelectorAll('.mp-head')].map((one) => one.textContent)).toEqual(['OpenAI', 'Anthropic']);
    expect(rows()).toEqual([['gpt-6.2', false], ['cx-opus', false]]);
    // Effort and speed belong to the model chosen, which runs in Claude: no Effort, and no bar.
    expect([strip(), host.querySelector('.mp-foot')]).toEqual([[], null]);
    click('.mp-row[data-model="gpt-6.2"]');
    expect(changes).toEqual([{ harness: 'codex', model: { follow: 'gpt' } }]);
    expect(field()).toBe('GPT 6.2 in Codex');
    open();
    click('.mp-row[data-model="cx-opus"]');
    expect(changes.at(-1)).toEqual({ harness: 'codex', model: { follow: 'opus' } });
  });

  it('shows Effort under the models on one line with its value and a dot per effort, and Speed in the bar as Standard | Fast', () => {
    show({ start: { harness: 'claude', model: { follow: 'opus' } } });
    open();

    expect(strip()).toEqual(['Effort (High)']);
    expect(segments('Effort')).toEqual([['Low', 'false'], ['High', 'true']]);
    expect(speed()).toEqual([['standard', 'true'], ['fast', 'false']]);
    expect([...host.querySelectorAll('.mp-speed button')].map((one) => one.textContent)).toEqual(['Standard', 'Fast']);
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
    click(fast);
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
    click('.mp-row[data-model="claude-sonnet-5"]');
    open();
    expect(host.querySelector('.mp-lead')?.textContent).toBe('Your choiceReset');
    click('[data-action="model-reset"]');
    expect(changes.at(-1)).toEqual({});
    expect(host.querySelector('.mp-lead')?.textContent).toBe('From Models and harnesses');
    expect(field()).toBe('Opus 5.5 · High in Claude');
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

  it('opens as a sheet on a phone, which Done closes', () => {
    vi.stubGlobal('screen', { width: 390, height: 844 });
    window.innerWidth = 390;
    show();
    open();

    expect(menu()).toBeNull();
    expect(host.querySelector('.dialog.mp-sheet .dialog-title')?.textContent).toBe('Model and harness');
    expect(host.querySelector('.mp-sheet .mp-row[data-model="claude-sonnet-5"]')).not.toBeNull();
    click([...host.querySelectorAll<HTMLElement>('.mp-sheet button')].find((one) => one.textContent === 'Done')!);
    expect(host.querySelector('.mp-sheet')).toBeNull();
    open();
    click('.mp-row[data-model="claude-sonnet-5"]');
    expect(changes).toEqual([{ harness: 'claude', model: { follow: 'sonnet' } }]);
    expect(host.querySelector('.mp-sheet')).toBeNull();
  });

  it("hides the sheet's Done while a question waits, its Cancel and go button being the ways out", () => {
    vi.stubGlobal('screen', { width: 390, height: 844 });
    window.innerWidth = 390;
    show({ confirm: () => ({ text: 'This stops this session. Continue?', go: 'Stop and resume' }) });
    open();
    const done = () => [...host.querySelectorAll('.mp-sheet .dialog-foot button')].map((one) => one.textContent);

    expect(done()).toEqual(['Done']);
    click('.mp-row[data-model="claude-sonnet-5"]');
    expect(done()).toEqual([]);
    click(button('Cancel'));
    expect(done()).toEqual(['Done']);
    // A sheet closed while its question waits opens again with its Done.
    click('.mp-row[data-model="claude-sonnet-5"]');
    act(() => void document.querySelector<HTMLElement>('.mp-sheet .dialog-close, .mp-sheet [aria-label="Close"]')!.click());
    open();
    expect(done()).toEqual(['Done']);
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
    expect(changes).toEqual([]);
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
    open();
    expect(host.querySelector('.mp-lead .waits')?.textContent).toBe('Switching from the next turn.');
  });

  it('shows a pick on its way in place, a spinner on the level or model it changes, no line above the list, and takes no other pick', () => {
    const effort = { ...chip, start: { harness: 'claude', model: { id: 'claude-opus-5-5' }, effort: 'high' } };

    show({ ...effort, switching: { harness: 'claude', model: { id: 'claude-opus-5-5' }, effort: 'low' } });
    open();
    expect(host.querySelector('.mp-lead')).toBeNull();
    expect([strip(), speed()]).toEqual([['Effort (Low)'], [['standard', 'true'], ['fast', 'false']]]);
    expect(host.querySelector('[data-level="effort"] .mp-spin .codicon-modifier-spin')).not.toBeNull();
    expect(host.querySelector('[data-level="speed"] .mp-spin')).toBeNull();
    expect(host.querySelector('.mp-dots')?.getAttribute('aria-disabled')).toBe('true');
    expect(host.querySelector('.mp-row[data-model="claude-sonnet-5"]')?.getAttribute('aria-disabled')).toBe('true');
    click(button('High'));
    click(fast);
    click('.mp-row[data-model="claude-sonnet-5"]');
    expect(changes).toEqual([]);
    // The field keeps what the session runs until the host confirms the switch.
    expect(field()).toBe('Opus 5.5 · High');
    show({ ...effort, switching: { harness: 'claude', model: { id: 'claude-sonnet-5' } } });
    expect(host.querySelector('.mp-row[data-model="claude-sonnet-5"] .mp-tick .mp-spin')).not.toBeNull();
    expect(host.querySelector('.mp-row .codicon-check')).toBeNull();
  });

  it('opens while frozen, as during a turn, leading the list with why and taking no pick, with no mark on the closed field', () => {
    show({ ...chip, frozen: 'These settings can change once this turn ends.', start: { harness: 'claude', model: { id: 'claude-opus-5-5' }, effort: 'high' } });
    expect(field()).toBe('Opus 5.5 · High');
    open();
    expect(host.querySelector('.mp-frozen')?.textContent).toBe('These settings can change once this turn ends.');
    expect(host.querySelector('.mp-row[data-model="claude-sonnet-5"]')?.getAttribute('aria-disabled')).toBe('true');
    click('.mp-row[data-model="claude-sonnet-5"]');
    click(button('Low'));
    expect(changes).toEqual([]);
    expect(host.querySelector('.mp-row .codicon-loading, .mp-level .mp-spin')).toBeNull();
  });

  it('during a turn still switches harness from the rail, but takes no pick in the bar, its warning box ending the models above the bar', () => {
    const pick = vi.fn();
    const modes: PermissionSection = { harness: 'claude', choices: [{ value: 'plan', label: 'Plan', icon: 'checklist' }, { value: 'manual', label: 'Manual', icon: 'lock' }], chosen: 'plan', bypass: null, pick };

    show({ ...chip, permission: modes, frozen: 'These settings can change once this turn ends.' });
    open();
    // The box is the models' last line, and the bar follows the models.
    expect(host.querySelector('.mp-main')?.lastElementChild?.className).toBe('mp-frozen');
    expect(host.querySelector('.mp-body')?.lastElementChild?.className).toBe('mp-foot');
    expect([...host.querySelectorAll<HTMLButtonElement>('.mp-speed button, [data-action="permission-menu"]')].map((one) => one.disabled)).toEqual([true, true, true]);
    click('[data-action="permission-menu"]');
    expect(host.querySelector('.mp-flyout')).toBeNull();
    click('.mp-rail [data-harness="codex"]');
    expect([title(), rows()]).toEqual(['Codex', [['gpt-6.2', false], ['cx-opus', false]]]);
    click('.mp-row[data-model="gpt-6.2"]');
    expect([changes, pick.mock.calls]).toEqual([[], []]);
  });

  it('drops a question that waits once a pick is on its way, as a Retry, showing that pick', () => {
    const asks = { confirm: (next: ModelPreference) => (JSON.stringify(next.model).includes('sonnet') ? { text: 'This stops this session. Continue?', go: 'Stop and resume' } : null) };

    show({ ...chip, ...asks });
    open();
    click('.mp-row[data-model="claude-sonnet-5"]');
    expect(host.querySelector('.mp-confirm')).not.toBeNull();
    show({ ...chip, ...asks, switching: { harness: 'claude', model: { id: 'claude-opus-5-5' }, effort: 'low' } });
    expect(host.querySelector('.mp-confirm')).toBeNull();
    expect(rows()).toEqual([['claude-opus-5-5', true], ['claude-sonnet-5', false]]);
  });

  it('is a plain label while nothing can be chosen, its reason the tooltip, opening nothing', () => {
    show({ ...chip, readOnly: 'A reply resumes this session on Opus 5.5.', warning: 'Refused.' });
    expect(host.querySelector('button[data-action="model-picker"]')).toBeNull();
    expect(host.querySelector('.mp-label')?.getAttribute('data-tip')).toBe('A reply resumes this session on Opus 5.5.');
    expect(host.querySelector('.mp-warn')?.getAttribute('data-tip')).toBe('Refused.');
    click('[data-action="model-picker"]');
    expect(menu()).toBeNull();
  });

  it('asks before a pick the host asks about, at the list foot, applying it only on the go button; Cancel drops it', () => {
    const asked: unknown[] = [];

    show({ ...chip, confirm: (next) => (asked.push(next), next.harness === 'codex' ? { text: 'This stops this Claude session. Continue?', go: 'Stop and continue in Codex' } : null) });
    open();
    click('.mp-rail [data-harness="codex"]');
    click('.mp-row[data-model="cx-opus"]');

    expect(changes).toEqual([]);
    expect(host.querySelector('.mp-confirm p')?.textContent).toBe('This stops this Claude session. Continue?');
    expect(host.querySelector('.mp-confirm [data-action="mp-go"]')?.className).toBe('dialog-button primary danger');
    // The pick shows as chosen while it waits, with its levels.
    expect(rows()).toEqual([['gpt-6.2', false], ['cx-opus', true]]);
    expect(strip()).toEqual(['Effort (Low)']);
    click(button('Cancel'));
    expect(host.querySelector('.mp-confirm')).toBeNull();
    click('.mp-row[data-model="cx-opus"]');
    click(button('Stop and continue in Codex'));
    expect(changes).toEqual([{ harness: 'codex', model: { follow: 'opus' } }]);
    expect(menu()).toBeNull();
    // A pick in the session's own harness applies at once.
    open();
    click('.mp-rail [data-harness="claude"]');
    click('.mp-row[data-model="claude-sonnet-5"]');
    expect(changes.at(-1)).toEqual({ harness: 'claude', model: { follow: 'sonnet' } });
  });

  it("drops a waiting question once another harness shows from the rail, either way, and keeps it on its own harness", () => {
    show({ ...chip, confirm: (next) => ({ text: `Continue in ${next.harness}?`, go: 'Go' }) });
    open();
    click('.mp-rail [data-harness="codex"]');
    click('.mp-row[data-model="cx-opus"]');
    click('.mp-rail [data-harness="codex"]');
    expect(host.querySelector('.mp-confirm p')?.textContent).toBe('Continue in codex?');
    click('.mp-rail [data-harness="claude"]');
    expect(host.querySelector('.mp-confirm')).toBeNull();
    expect(rows()).toEqual([['claude-opus-5-5', true], ['claude-sonnet-5', false]]);
    click('.mp-row[data-model="claude-sonnet-5"]');
    expect(host.querySelector('.mp-confirm p')?.textContent).toBe('Continue in claude?');
    click('.mp-rail [data-harness="codex"]');
    expect(host.querySelector('.mp-confirm')).toBeNull();
    expect(rows()).toEqual([['gpt-6.2', false], ['cx-opus', false]]);
    expect(changes).toEqual([]);
  });

  it("asks its question again on each draw, so its words follow what the go button sends now", () => {
    let words = 'This stops this session and resumes it in the terminal. Continue?';
    const confirm = () => ({ text: words, go: 'Stop and resume' });

    show({ ...chip, confirm });
    open();
    click('.mp-row[data-model="claude-sonnet-5"]');
    expect(host.querySelector('.mp-confirm p')?.textContent).toBe(words);
    words = 'This interrupts the turn, stops this session and resumes it in the terminal. Continue?';
    show({ ...chip, confirm });
    expect(host.querySelector('.mp-confirm p')?.textContent).toBe(words);
  });

  it('keeps one 300 ms timer across label refinements under the same readingKey, and resets only for a new readingKey', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    show({ variant: 'chip', harnesses: [], base: null, start: {}, disabled: true, reading: 'Reading harnesses…', readingKey: 'w1' });
    expect(field()).toBe('');

    act(() => void vi.advanceTimersByTime(200));
    // Refining the label under the same readingKey at 200 ms does not restart the 300 ms wait.
    show({ variant: 'chip', harnesses: [], base: null, start: {}, disabled: true, reading: 'Reading how it starts…', readingKey: 'w1' });
    expect(field()).toBe('');

    act(() => void vi.advanceTimersByTime(READ_DELAY_MS - 200));
    expect(field()).toBe('Reading how it starts…');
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
  let picks: (string | null)[];
  let question: ((mode: string) => { text: string; go: string } | null) | undefined;
  /** A host's modes, as a start's choice: Inherit Manual first, then each mode, Bypass permissions last. */
  const section = (chosen: string | null, patch: Partial<PermissionSection> = {}): PermissionSection => ({
    harness: 'claude',
    choices: [{ value: null, label: 'Inherit Manual', icon: 'settings-gear' }, { value: 'acceptEdits', label: 'Accept edits', icon: 'edit' }, { value: 'plan', label: 'Plan', icon: 'checklist' }, { value: 'bypassPermissions', label: 'Bypass permissions', icon: 'shield', bypass: true }],
    chosen,
    bypass: chosen === 'bypassPermissions' ? 'Bypass permissions' : null,
    ...(question === undefined ? {} : { confirm: question }),
    pick: (mode) => void picks.push(mode),
    ...patch,
  });

  beforeEach(() => {
    picks = [];
    question = undefined;
  });

  it('puts the mode at the bar\'s right, which opens a flyout above it of a row per mode, the chosen one checked and Bypass permissions in the warning colour', () => {
    show({ ...chip, permission: section('acceptEdits') });
    open();
    // Speed at the bar's left, the mode's button at its right.
    expect([...host.querySelector('.mp-foot')!.children].map((one) => one.className)).toEqual(['mp-speed', 'mp-mode-button']);
    expect([modeButton().textContent, modeButton().querySelector('.codicon-edit') !== null, modeButton().getAttribute('aria-expanded')]).toEqual(['Accept edits', true, 'false']);
    click(modeButton());
    expect(host.querySelector('.mp-flyout-title')?.textContent).toBe('Permissions');
    expect(modeRows()).toEqual([['', 'Inherit Manual', 'false', false], ['acceptEdits', 'Accept edits', 'true', false], ['plan', 'Plan', 'false', false], ['bypassPermissions', 'Bypass permissions', 'false', true]]);
    // Picking applies it and closes the flyout, the list staying open.
    click('[data-action="permission-mode"][data-mode="plan"]');
    expect([picks, flyout(), menu() !== null]).toEqual([['plan'], null, true]);
  });

  it('marks Bypass permissions on the button with the warning colour and its shield, as the closed chip does', () => {
    show({ ...chip, permission: section('bypassPermissions') });
    expect(host.querySelector('.mp-chip-field .mp-bypass')).not.toBeNull();
    open();
    expect([modeButton().classList.contains('warn'), modeButton().querySelector('.mp-shield') !== null, modeButton().textContent]).toEqual([true, true, 'Bypass permissions']);
  });

  it('closes the flyout before the list on Esc, and on a press elsewhere in the list', () => {
    show({ ...chip, permission: section('plan') });
    open();
    click(modeButton());
    // The flyout opens on the chosen mode, and Up and Down stay in it.
    expect(document.activeElement?.getAttribute('data-mode')).toBe('plan');
    key(document.activeElement!, 'ArrowDown');
    expect(document.activeElement?.getAttribute('data-mode')).toBe('bypassPermissions');
    key(document.activeElement!, 'ArrowDown');
    expect(document.activeElement?.getAttribute('data-mode')).toBe('bypassPermissions');
    key(document.activeElement!, 'Escape');
    expect([flyout(), menu() !== null, document.activeElement]).toEqual([null, true, modeButton()]);
    click(modeButton());
    act(() => void host.querySelector('.mp-title')!.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    expect([flyout(), menu() !== null]).toEqual([null, true]);
    key(modeButton(), 'Escape');
    expect(menu()).toBeNull();
  });

  it('asks in the flyout before a mode that restarts the session, applying it only on the go button', () => {
    question = (mode) => (mode === 'plan' ? { text: 'This stops the session and resumes it with Plan permissions.', go: 'Restart' } : null);
    show({ ...chip, permission: section('acceptEdits') });
    open();
    click(modeButton());
    click('[data-action="permission-mode"][data-mode="plan"]');
    expect([picks, flyout()?.querySelector('.mp-confirm p')?.textContent]).toEqual([[], 'This stops the session and resumes it with Plan permissions.']);
    click('[data-action="permission-restart-cancel"]');
    expect([flyout() !== null, flyout()?.querySelector('.mp-confirm')]).toEqual([true, null]);
    click('[data-action="permission-mode"][data-mode="plan"]');
    click('[data-action="permission-restart"]');
    expect([picks, flyout()]).toEqual([['plan'], null]);
  });

  it('shows a change on its way as a spinner on the button, and why no mode can be picked in the flyout, its rows taking no pick', () => {
    show({ ...chip, permission: section('plan', { busy: true }) });
    open();
    expect(modeButton().querySelector('.codicon-loading')).not.toBeNull();
    show({ ...chip, permission: section('plan', { blocked: 'Codex changes its mode only between turns.' }) });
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
