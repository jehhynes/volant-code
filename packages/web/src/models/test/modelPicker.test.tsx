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
const google: ModelProvider = { id: 'google', label: 'Google' };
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
const gemini = harness('gemini', 'Gemini', [google], [model('gemini', 'gemini-4', { label: 'Gemini 4', family: 'gemini', provider: 'google', isDefault: true })]);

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
const segments = (label: string) => [...host.querySelectorAll(`.mp-seg[aria-label="${label}"] button`)].map((one) => [one.textContent, one.getAttribute('aria-pressed')]);
const type = (selector: string, text: string) =>
  act(() => {
    const box = host.querySelector<HTMLInputElement>(selector)!;

    box.value = text;
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });

describe('ModelPicker', () => {
  it('reads as its inherited label alone while the inherited choice names no harness yet, as a playbook another environment chooses', () => {
    show({ inherited: { label: "Playbook's default", choice: {} }, readOnly: 'Chosen there.' });
    expect(field()).toBe("Playbook's default");
  });

  it('opens on a search box, the inherited row, the harness default with a chip per harness, and the models under their providers', () => {
    show();
    expect(field()).toBe("Default: Claude's default in Claude");
    expect(menu()).toBeNull();
    open();

    expect(host.querySelector('.mp-search input')).not.toBeNull();
    expect(host.querySelector('[data-recent]')).toBeNull();
    expect(host.querySelector('[data-inherit]')?.getAttribute('aria-checked')).toBe('true');
    expect([...host.querySelectorAll('[data-default] .mp-chip')].map((one) => one.getAttribute('data-harness'))).toEqual(['claude', 'codex']);
    expect([...host.querySelectorAll('.mp-head')].map((one) => one.textContent)).toEqual(['Anthropic', 'OpenAI']);
    expect([...host.querySelectorAll('.mp-row[data-model]')].map((one) => [one.querySelector('.mp-name')!.textContent, [...one.querySelectorAll('.mp-chip')].map((chip) => chip.getAttribute('data-harness'))])).toEqual([
      ['Opus 5.5', ['claude', 'codex']],
      ['Sonnet 5', ['claude']],
      ['GPT 6.2', ['codex']],
    ]);
    // No manage link where the host cannot open Settings.
    expect(host.querySelector('.mp-manage')).toBeNull();
  });

  it("picks a row's model in the current harness, following its family while it is the newest, and closes", () => {
    show();
    open();
    click('.mp-row[data-model="claude-sonnet-5"]');

    expect(changes).toEqual([{ harness: 'claude', model: { follow: 'sonnet' } }]);
    expect(menu()).toBeNull();
    expect(field()).toBe('Sonnet 5 in Claude');
  });

  it("opens the chosen row's strip: an effort sets it and Default clears it, Pin this version stores the ID, and Follow the newest goes back", () => {
    show({ start: { harness: 'claude', model: { follow: 'opus' } } });
    open();

    expect(host.querySelector('.mp-row.chosen')?.getAttribute('data-model')).toBe('claude-opus-5-5');
    expect(segments('Effort')).toEqual([['Default', 'true'], ['Low', 'false'], ['High', 'false']]);
    expect(segments('Speed')).toEqual([['Default', 'true'], ['Standard', 'false'], ['Fast', 'false']]);
    click(button('High'));
    expect(changes.at(-1)).toEqual({ harness: 'claude', model: { follow: 'opus' }, effort: 'high' });
    // The strip's changes leave the list open.
    expect(menu()).not.toBeNull();
    expect(segments('Effort')[2]).toEqual(['High', 'true']);
    click(button('Fast'));
    click(button('Pin this version'));
    expect(changes.at(-1)).toEqual({ harness: 'claude', model: { id: 'claude-opus-5-5' }, effort: 'high', speed: 'fast' });
    expect(button('Follow the newest')).toBeDefined();
    click(button('Follow the newest'));
    expect(changes.at(-1)).toEqual({ harness: 'claude', model: { follow: 'opus' }, effort: 'high', speed: 'fast' });
    click(host.querySelector('.mp-seg[aria-label="Effort"] button[data-value=""]')!);
    expect(changes.at(-1)).toEqual({ harness: 'claude', model: { follow: 'opus' }, speed: 'fast' });
    expect(field()).toBe('Opus 5.5 · Fast in Claude');
  });

  it('takes Other model ID… as typed in the current harness', () => {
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

  it('shows Recent only where the host passes it, and only the choices made for the same environment', () => {
    const choices = recentChoices();

    show({ recent: { choices, environment: '' } });
    open();
    expect(host.querySelector('[data-recent]')).toBeNull();
    click('.mp-row[data-model="gpt-6.2"]');
    open();
    expect([...host.querySelectorAll('[data-recent]')].map((one) => one.textContent)).toEqual(['GPT 6.2Codex']);

    // Another environment's selector shares the page's choices but not this one's.
    act(() => render(null, host));
    show({ recent: { choices, environment: 'laptop' } });
    open();
    expect(host.querySelector('[data-recent]')).toBeNull();

    // Without `recent`, as in Settings, none.
    act(() => render(null, host));
    show();
    open();
    expect(host.querySelector('[data-recent]')).toBeNull();
  });

  it('clears the value with the inherited row', () => {
    show({ start: { harness: 'codex', model: { id: 'gpt-6.2' }, effort: 'high' } });
    expect(field()).toBe('GPT 6.2 · High in Codex');
    open();
    expect(host.querySelector('[data-inherit]')?.getAttribute('aria-checked')).toBe('false');
    click('[data-inherit]');

    expect(changes).toEqual([{}]);
    expect(field()).toBe("Default: Claude's default in Claude");
  });

  it('asks which harness for a row that runs in several, none of them the current one, and takes the chip pressed', () => {
    show({ harnesses: [claude, codex, gemini], start: { harness: 'gemini' } });
    open();
    click('.mp-row[data-model="claude-opus-5-5"]');

    expect(changes).toEqual([]);
    expect(host.querySelector('.mp-note')?.textContent).toBe(' Opus 5.5 runs in Claude and Codex: pick one.');
    click('.mp-row[data-model="claude-opus-5-5"] .mp-chip[data-harness="codex"]');
    expect(changes).toEqual([{ harness: 'codex', model: { follow: 'opus' } }]);
  });

  it("scoped to one harness, lists its models without chips under its own default, and picks that harness's default", () => {
    show({ harnesses: [claude, codex], scope: 'codex', inherited: { label: "Codex's default", choice: { harness: 'codex', model: 'default' } }, start: { model: { id: 'gpt-6.2' } } });
    open();

    expect(host.querySelector('.mp-chip')).toBeNull();
    expect([...host.querySelectorAll('.mp-row[data-model]')].map((one) => one.getAttribute('data-model'))).toEqual(['gpt-6.2', 'cx-opus']);
    // Its default is the inherited row, so no second row names it.
    expect(host.querySelector('[data-default]')).toBeNull();
    click('[data-inherit]');
    expect(changes).toEqual([{}]);
    expect(field()).toBe("Codex's default");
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

  it("keeps an inherited value's prefix in its own span, which a phone's composer chip hides, while the sheet's inherited row names the harness's default and its model", () => {
    vi.stubGlobal('screen', { width: 390, height: 844 });
    window.innerWidth = 390;
    show({ variant: 'chip', inherited: { label: "Claude's default", choice: { harness: 'claude', model: { id: 'claude-opus-5-5' } } } });

    expect(host.querySelector('.mp-chip-field .mp-from')?.textContent).toBe("Claude's default: ");
    expect(host.querySelector('.mp-chip-field .mp-closed-text')?.textContent).toMatch(/^Claude's default: Opus 5\.5/);
    open();
    expect(host.querySelector('.mp-sheet [data-inherit] .mp-name')?.textContent).toBe("Claude's default");
    expect(host.querySelector('.mp-sheet [data-inherit] .mp-sub')?.textContent).toContain('Opus 5.5');
  });

  it('offers Show all for the hidden models, and Manage harnesses and models… where the host can open Settings', () => {
    const manage = vi.fn();

    show({ manage });
    open();
    expect(host.querySelector('.mp-row[data-model="claude-opus-5-1"]')).toBeNull();
    click(button('Show all'));
    expect(host.querySelector('.mp-row[data-model="claude-opus-5-1"] .mp-sub')?.textContent).toBe('hidden');
    expect(button('Show fewer')).toBeDefined();
    click(host.querySelector('.mp-manage')!);
    expect(manage).toHaveBeenCalledTimes(1);
    expect(menu()).toBeNull();
  });
});

describe("ModelPicker as a running session's chip", () => {
  it('reads as plain text, its mark and model with no chevron, while a form field keeps its chevron', () => {
    show({ scope: 'claude', variant: 'chip', inherited: null, start: { harness: 'claude', model: { id: 'claude-opus-5-5' } } });
    expect(host.querySelector('.mp-chip-field .mp-mark')).not.toBeNull();
    expect(host.querySelector('.mp-chip-field [class*="codicon-chevron"]')).toBeNull();
    show({});
    expect(host.querySelector('.mp-field [class*="codicon-chevron"]')).not.toBeNull();
  });

  it('reads a switch that waits as the model before an arrow, and leads its list with the note the host gives', () => {
    show({ scope: 'claude', variant: 'chip', inherited: null, before: 'Opus 5.5', note: <span class="waits">Switching from the next turn.</span>, start: { harness: 'claude', model: { id: 'claude-sonnet-5' }, effort: 'high' } });
    expect(field()).toBe('Opus 5.5 → Sonnet 5 · High');
    open();
    expect(host.querySelector('.mp-lead .waits')?.textContent).toBe('Switching from the next turn.');
  });

  it('shows a read-only session without a lock, and opens to its reason and the model alone, choosing nothing', () => {
    show({ scope: 'claude', variant: 'chip', inherited: null, readOnly: 'Switch in its console.', warning: 'Refused.', start: { harness: 'claude', model: { id: 'claude-opus-5-5' } } });
    expect(host.querySelector('.mp-lock')).toBeNull();
    expect(host.querySelector('.mp-warn')?.getAttribute('title')).toBe('Refused.');
    open();
    expect(host.querySelector('.mp-body')?.textContent).toContain('Switch in its console.');
    expect(host.querySelectorAll('.mp-body button')).toHaveLength(0);
    expect(host.querySelector('.mp-search')).toBeNull();
    expect(changes).toEqual([]);
  });

  it('ends its list, read-only too, with the row the host gives, which closes the list and runs', () => {
    const run = vi.fn();

    show({ scope: 'claude', variant: 'chip', inherited: null, readOnly: 'Switch in its console.', last: { label: 'Continue in another harness…', icon: 'arrow-swap', run }, start: { harness: 'claude', model: { id: 'claude-opus-5-5' } } });
    open();
    click('[data-action="mp-last"]');
    expect([run.mock.calls.length, menu()]).toEqual([1, null]);

    show({ scope: 'claude', variant: 'chip', inherited: null, last: { label: 'Continue in another harness…', icon: 'arrow-swap', run }, start: { harness: 'claude', model: { id: 'claude-opus-5-5' } } });
    open();
    expect(host.querySelector('[data-action="mp-last"]')?.textContent?.trim()).toBe('Continue in another harness…');
  });

  it('shows Runs as only where the host passes it, read-only too, and sends a pick of the other mode, keeping the list open', () => {
    const modes: string[] = [];
    const runsAs = (refusal: string | null = null) => ({ mode: 'structured' as const, refusal, set: (mode: string) => modes.push(mode) });

    show({ scope: 'claude', variant: 'chip', start: { harness: 'claude' } });
    open();
    expect(host.querySelector('.mp-runs-as')).toBeNull();

    show({ scope: 'claude', variant: 'chip', start: { harness: 'claude' }, runsAs: runsAs() });
    expect(segments('Runs as')).toEqual([['Structured', 'true'], ['Terminal', 'false']]);
    click(button('Structured'));
    click(button('Terminal'));
    expect(modes).toEqual(['terminal']);
    expect(menu()).not.toBeNull();

    show({ scope: 'claude', variant: 'chip', inherited: null, readOnly: 'Switch in its console.', start: { harness: 'claude', model: { id: 'claude-opus-5-5' } }, runsAs: runsAs('A turn runs.') });
    expect(segments('Runs as')).toEqual([['Structured', 'true'], ['Terminal', 'false']]);
    expect(button('Terminal').hasAttribute('disabled')).toBe(true);
    expect(host.querySelector('.mp-runs-as')!.textContent).toContain('A turn runs.');
  });
});
