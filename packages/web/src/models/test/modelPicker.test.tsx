import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'preact';
import { useState } from 'preact/hooks';
import { act } from 'preact/test-utils';
import type { ModelPreference, ModelProvider, ShownModel } from '@volant/shared/models';
import { ModelPicker } from '../modelPicker.js';
import type { ModelPickerProps } from '../modelPicker.js';
import type { PickerHarness } from '../pickerRows.js';
import { recentChoices } from '../recentChoices.js';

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
  model('codex', 'cx-opus', { label: 'Opus 5.5', family: 'opus', provider: 'anthropic', model: 'opus-5.5', efforts: ['low', 'high'] }),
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

const show = (props: Partial<Omit<ModelPickerProps, 'value' | 'onChange'>> & { start?: ModelPreference } = {}) =>
  act(() => render(<Host harnesses={[claude, codex]} inherited={{ label: 'Default', choice: { harness: 'claude', model: 'default' } }} start={{}} {...props} />, host));
const click = (target: string | Element) => act(() => (typeof target === 'string' ? host.querySelector<HTMLElement>(target)! : (target as HTMLElement)).click());
const open = () => click('[data-action="model-picker"]');
const field = () => host.querySelector('[data-action="model-picker"]')!.textContent;
const menu = () => host.querySelector('.mp-menu');
const button = (text: string) => [...host.querySelectorAll<HTMLElement>('.mp-body button')].find((one) => one.textContent?.trim() === text)!;
const rows = () => [...host.querySelectorAll('.mp-row[data-model]')].map((one) => [one.getAttribute('data-model'), one.getAttribute('aria-checked') === 'true', one.querySelector('.mp-sub')!.textContent!.endsWith('default')]);
const tabs = () => [...host.querySelectorAll('.mp-tabs button')].map((one) => [one.getAttribute('data-harness'), one.getAttribute('aria-pressed')]);
const options = () => host.querySelector('.mp-options .mp-sub');
const segments = (label: string) => [...host.querySelectorAll(`.mp-seg[aria-label="${label}"] button`)].map((one) => [one.textContent, one.getAttribute('aria-pressed')]);
const type = (selector: string, text: string) =>
  act(() => {
    const box = host.querySelector<HTMLInputElement>(selector)!;

    box.value = text;
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });

describe('ModelPicker', () => {
  it('reads as its inherited label alone while the inherited choice names no harness yet, as a playbook another environment chooses', () => {
    show({ inherited: { label: "Playbook's default", choice: {} } });
    expect(field()).toBe("Playbook's default");
  });

  it("opens on a segment per harness, the inherited one shown, then its models, the one it inherits checked, with no search until Show all", () => {
    show();
    expect(field()).toBe('Default: Opus 5.5 in Claude');
    expect(menu()).toBeNull();
    open();

    expect(tabs()).toEqual([['claude', 'true'], ['codex', 'false']]);
    expect(host.querySelector('.mp-search')).toBeNull();
    expect(host.querySelector('.mp-head')).toBeNull();
    // No row repeats the default: its own model's row is checked, and marked default.
    expect(rows()).toEqual([['claude-opus-5-5', true, true], ['claude-sonnet-5', false, false]]);
    expect(host.querySelector('.mp-manage')).toBeNull();
  });

  it("picks a model, following its family while it is the newest, and marks the default's row; picking the default stores nothing again", () => {
    show();
    open();
    click('.mp-row[data-model="claude-sonnet-5"]');

    expect(changes).toEqual([{ harness: 'claude', model: { follow: 'sonnet' } }]);
    expect(menu()).toBeNull();
    expect(field()).toBe('Sonnet 5 in Claude');
    open();
    expect(rows()).toEqual([['claude-opus-5-5', false, true], ['claude-sonnet-5', true, false]]);
    click('.mp-row[data-model="claude-opus-5-5"]');
    expect(changes.at(-1)).toEqual({});
  });

  it("shows another harness's models on its segment, its own default marked, and picks there: its default stores the harness alone", () => {
    const tab = vi.fn();

    show({ onTab: tab });
    open();
    click('.mp-tabs [data-harness="codex"]');

    expect(tab).toHaveBeenCalledWith('codex');
    expect([...host.querySelectorAll('.mp-head')].map((one) => one.textContent)).toEqual(['OpenAI', 'Anthropic']);
    expect(rows()).toEqual([['gpt-6.2', false, true], ['cx-opus', false, false]]);
    // Options belong to the model chosen, which runs in Claude.
    expect(options()).toBeNull();
    click('.mp-row[data-model="gpt-6.2"]');
    expect(changes).toEqual([{ harness: 'codex' }]);
    expect(field()).toBe('GPT 6.2 in Codex');
    open();
    click('.mp-row[data-model="cx-opus"]');
    expect(changes.at(-1)).toEqual({ harness: 'codex', model: { follow: 'opus' } });
  });

  it("shows Options closed to the values it runs, each default muted and a chosen one plain; open, an effort sets it and its default clears it", () => {
    show({ start: { harness: 'claude', model: { follow: 'opus' } } });
    open();

    expect(options()?.textContent).toBe('High effort · Standard speed');
    expect(options()?.querySelectorAll('.mp-set')).toHaveLength(0);
    click('.mp-options');
    expect(segments('Effort')).toEqual([['Low', 'false'], ['High', 'true']]);
    expect(segments('Speed')).toEqual([['Standard', 'true'], ['Fast', 'false']]);
    click(button('Low'));
    expect(changes.at(-1)).toEqual({ harness: 'claude', model: { follow: 'opus' }, effort: 'low' });
    // Options' changes leave the list open.
    expect(menu()).not.toBeNull();
    expect([...options()!.querySelectorAll('.mp-set')].map((one) => one.textContent)).toEqual(['Low effort']);
    click(button('High'));
    expect(changes.at(-1)).toEqual({ harness: 'claude', model: { follow: 'opus' } });
    click(button('Fast'));
    click(button('Pin this version'));
    expect(changes.at(-1)).toEqual({ harness: 'claude', model: { id: 'claude-opus-5-5' }, speed: 'fast' });
    click(button('Follow the newest'));
    expect(changes.at(-1)).toEqual({ harness: 'claude', model: { follow: 'opus' }, speed: 'fast' });
    expect(field()).toBe('Opus 5.5 · Fast in Claude');
  });

  it("names the inherited effort as Options' default, so choosing it stores none", () => {
    show({ inherited: { label: "Playbook's default", choice: { harness: 'claude', model: { follow: 'opus' }, effort: 'low' } } });
    open();
    expect(options()?.textContent).toBe('Low effort · Standard speed');
    click('.mp-options');
    click(button('High'));
    expect(changes.at(-1)).toEqual({ effort: 'high' });
    click(button('Low'));
    expect(changes.at(-1)).toEqual({});
  });

  it('takes Other model ID… as typed in the harness shown', () => {
    show({ start: { harness: 'codex' } });
    open();
    click(button('Other model ID…'));
    type('.mp-other input', ' gpt-7-preview ');
    act(() => host.querySelector<HTMLFormElement>('.mp-other')!.requestSubmit());

    expect(changes).toEqual([{ harness: 'codex', model: { id: 'gpt-7-preview' } }]);
    expect(menu()).toBeNull();
    // A model its list does not have shows with its note.
    expect(host.querySelector('.mp-warn')?.getAttribute('title')).toBe('Not listed by Codex');
  });

  it("shows Recent only where the host passes it, for the harness shown and the same environment", () => {
    const choices = recentChoices();

    show({ recent: { choices, environment: '' } });
    open();
    expect(host.querySelector('[data-recent]')).toBeNull();
    click('.mp-tabs [data-harness="codex"]');
    click('.mp-row[data-model="cx-opus"]');
    open();
    expect([...host.querySelectorAll('[data-recent]')].map((one) => one.textContent)).toEqual(['Opus 5.5']);
    click('.mp-tabs [data-harness="claude"]');
    expect(host.querySelector('[data-recent]')).toBeNull();

    // Another environment's selector shares the page's choices but not this one's.
    act(() => render(null, host));
    show({ recent: { choices, environment: 'laptop' }, start: { harness: 'codex' } });
    open();
    expect(host.querySelector('[data-recent]')).toBeNull();
  });

  it('scoped to one harness, shows no segments, and its default model stores nothing', () => {
    show({ harnesses: [claude, codex], scope: 'codex', inherited: { label: "Codex's default", choice: { harness: 'codex', model: 'default' } }, start: { model: { id: 'cx-opus' } } });
    open();

    expect(host.querySelector('.mp-tabs')).toBeNull();
    expect(rows()).toEqual([['gpt-6.2', false, true], ['cx-opus', true, false]]);
    click('.mp-row[data-model="gpt-6.2"]');
    expect(changes).toEqual([{}]);
    expect(field()).toBe("Codex's default: GPT 6.2");
  });

  it('opens as a sheet on a phone, which Done closes', () => {
    vi.stubGlobal('screen', { width: 390, height: 844 });
    window.innerWidth = 390;
    show();
    open();

    expect(menu()).toBeNull();
    expect(host.querySelector('.dialog.mp-sheet .dialog-title')?.textContent).toBe('Harness and model');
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

  it("keeps an inherited value's prefix in its own span, which a phone's composer chip hides", () => {
    vi.stubGlobal('screen', { width: 390, height: 844 });
    window.innerWidth = 390;
    show({ variant: 'chip', inherited: { label: "Claude's default", choice: { harness: 'claude', model: { id: 'claude-opus-5-5' } } } });

    expect(host.querySelector('.mp-chip-field .mp-from')?.textContent).toBe("Claude's default: ");
    expect(host.querySelector('.mp-chip-field .mp-closed-text')?.textContent).toMatch(/^Claude's default: Opus 5\.5/);
  });

  it('offers search and the hidden models after Show all, and Manage harnesses and models… where the host can open Settings', () => {
    const manage = vi.fn();

    show({ manage });
    open();
    expect(host.querySelector('.mp-row[data-model="claude-opus-5-1"]')).toBeNull();
    click(button('Show all'));
    expect(host.querySelector('.mp-row[data-model="claude-opus-5-1"] .mp-sub')?.textContent).toBe('hidden');
    type('.mp-search input', 'sonnet');
    expect(rows().map(([id]) => id)).toEqual(['claude-sonnet-5']);
    expect(button('Show fewer')).toBeDefined();
    click(host.querySelector('.mp-manage')!);
    expect(manage).toHaveBeenCalledTimes(1);
    expect(menu()).toBeNull();
  });

  it("shows a harness that cannot be chosen as a disabled segment, and a model it refuses as a disabled row, each saying why", () => {
    show({ harnesses: [{ ...claude, refuses: { 'claude-sonnet-5': 'About 900k tokens; Sonnet 5 takes 200k.' } }, { ...codex, unavailable: 'Codex is signed out.' }] });
    open();

    expect(host.querySelector('.mp-tabs [data-harness="codex"]')?.getAttribute('title')).toBe('Codex is signed out.');
    expect(host.querySelector('.mp-tabs [data-harness="codex"]')?.getAttribute('aria-disabled')).toBe('true');
    // Pressed, it stays on Claude and says why under the segments, as a phone shows no tooltip.
    click('.mp-tabs [data-harness="codex"]');
    expect([host.querySelector('.mp-why')?.textContent, tabs()]).toEqual(['Codex is signed out.', [['claude', 'true'], ['codex', 'false']]]);
    expect(host.querySelector('.mp-row[data-model="claude-sonnet-5"]')?.getAttribute('title')).toBe('About 900k tokens; Sonnet 5 takes 200k.');
    click('.mp-row[data-model="claude-sonnet-5"]');
    expect(changes).toEqual([]);
  });
});

describe("ModelPicker as a running session's chip", () => {
  const chip = { variant: 'chip' as const, inherited: null, start: { harness: 'claude', model: { id: 'claude-opus-5-5' } } };

  it('reads as plain text, its mark and model with no chevron, while a form field keeps its chevron', () => {
    show(chip);
    expect(host.querySelector('.mp-chip-field .mp-mark')).not.toBeNull();
    expect(host.querySelector('.mp-chip-field [class*="codicon-chevron"]')).toBeNull();
    show({});
    expect(host.querySelector('.mp-field [class*="codicon-chevron"]')).not.toBeNull();
  });

  it('reads a switch that waits as the model before an arrow, and leads its list with the note the host gives', () => {
    show({ ...chip, before: 'Opus 5.5', note: <span class="waits">Switching from the next turn.</span>, start: { harness: 'claude', model: { id: 'claude-sonnet-5' }, effort: 'high' } });
    expect(field()).toBe('Opus 5.5 → Sonnet 5 · High');
    open();
    expect(host.querySelector('.mp-lead .waits')?.textContent).toBe('Switching from the next turn.');
  });

  it('is a plain label while nothing can be chosen, its reason the tooltip, opening nothing', () => {
    show({ ...chip, readOnly: 'A reply resumes this session on Opus 5.5.', warning: 'Refused.' });
    expect(host.querySelector('button[data-action="model-picker"]')).toBeNull();
    expect(host.querySelector('.mp-label')?.getAttribute('title')).toBe('A reply resumes this session on Opus 5.5.');
    expect(host.querySelector('.mp-warn')?.getAttribute('title')).toBe('Refused.');
    click('[data-action="model-picker"]');
    expect(menu()).toBeNull();
  });

  it('asks before a pick the host asks about, at the list foot, applying it only on the go button; Cancel drops it', () => {
    const asked: unknown[] = [];

    show({ ...chip, runsAs: { mode: 'structured', default: 'structured', refusal: null, set: () => undefined }, confirm: (pick) => (asked.push(pick), 'choice' in pick && pick.choice.harness === 'codex' ? { text: 'This stops this Claude session. Continue?', go: 'Stop and continue in Codex' } : null) });
    open();
    click('.mp-tabs [data-harness="codex"]');
    click('.mp-row[data-model="cx-opus"]');

    expect(changes).toEqual([]);
    expect(host.querySelector('.mp-confirm p')?.textContent).toBe('This stops this Claude session. Continue?');
    expect(host.querySelector('.mp-confirm [data-action="mp-go"]')?.className).toBe('dialog-button primary danger');
    // The pick shows as chosen while it waits, with its Options, which leave out the session's Runs as.
    expect(rows()).toEqual([['gpt-6.2', false, true], ['cx-opus', true, false]]);
    expect(options()?.textContent).toBe('Default effort');
    click(button('Cancel'));
    expect(host.querySelector('.mp-confirm')).toBeNull();
    click('.mp-row[data-model="cx-opus"]');
    click(button('Stop and continue in Codex'));
    expect(changes).toEqual([{ harness: 'codex', model: { follow: 'opus' } }]);
    expect(menu()).toBeNull();
    // A pick in the session's own harness applies at once.
    open();
    click('.mp-tabs [data-harness="claude"]');
    click('.mp-row[data-model="claude-sonnet-5"]');
    expect(changes.at(-1)).toEqual({ harness: 'claude', model: { follow: 'sonnet' } });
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

  it('puts Runs as in Options where the host passes it, asking first where it says so, and disables it with why it cannot switch', () => {
    const modes: string[] = [];
    const runsAs = (refusal: string | null = null) => ({ mode: 'structured' as const, default: 'structured' as const, refusal, set: (mode: string) => void modes.push(mode) });

    show(chip);
    open();
    expect(options()?.textContent).toBe('High effort · Standard speed');

    show({ ...chip, runsAs: runsAs(), confirm: (pick) => ('mode' in pick ? { text: 'This stops this session and resumes it in the terminal. Continue?', go: 'Stop and resume' } : null) });
    expect(options()?.textContent).toBe('High effort · Standard speed · Structured');
    click('.mp-options');
    expect(segments('Runs as')).toEqual([['Structured', 'true'], ['Terminal', 'false']]);
    click(button('Terminal'));
    expect(modes).toEqual([]);
    expect(segments('Runs as')).toEqual([['Structured', 'false'], ['Terminal', 'true']]);
    expect([...options()!.querySelectorAll('.mp-set')].map((one) => one.textContent)).toEqual(['Terminal']);
    click(button('Stop and resume'));
    expect(modes).toEqual(['terminal']);

    show({ ...chip, runsAs: runsAs('Claude waits on a request; answer it first.') });
    open();
    click('.mp-options');
    expect(button('Terminal').hasAttribute('disabled')).toBe(true);
    expect(host.querySelector('.mp-seg[aria-label="Runs as"]')?.getAttribute('title')).toBe('Claude waits on a request; answer it first.');
  });
});
