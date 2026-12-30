import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act } from 'preact/test-utils';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';
import type { PermissionCard } from '@volant/shared/conversation/permission';
import { mount } from '../../shell/island.js';
import { askerText, codeSpans, PermissionCardView, ServerRequestView, timeLeft } from '../permissionCard.js';
import type { ServerRequest } from '@volant/shared/routes/sessionRoutes';
import type { PermissionCardActions } from '../permissionCard.js';
import { html } from '../../test/html.js';
import { READ_DELAY_MS, WORKING_MS } from '../../shell/readDelay.js';

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

const NOW = 1_000_000;
const card: PermissionCard = {
  id: 'L:3',
  tool: 'Bash',
  summary: 'npm test -- --run packages/web',
  detail: null,
  asker: { kind: 'agent', label: 'general-purpose agent' },
  why: 'Run the web unit tests',
  since: NOW - 5_000,
  expires: NOW + 102_000,
  decisions: [
    { id: 'no', kind: 'deny', label: 'Deny', reason: { placeholder: 'Reason for "Deny" (optional)' } },
    { id: 'always', kind: 'allow-always', label: 'Allow `npm test *` in this project' },
    { id: 'once', kind: 'allow-once', label: 'Allow once' },
  ],
  more: true,
  notNow: null,
};
const session = { id: 's1', state: 'waiting', modes: { active: ['terminal'] } } as unknown as SessionView;

function drawn(shown: PermissionCard = card, openConsole: (() => void) | null = () => {}, host = document.createElement('div')) {
  const actions: PermissionCardActions & { answerPermission: ReturnType<typeof vi.fn> } = { answerPermission: vi.fn(async (): Promise<string | null> => null), requestValue: vi.fn(), openConsole };
  document.body.append(host);
  mount(host, <PermissionCardView card={shown} who="Claude" values={new Map([['L:3:reason', 'Use pnpm']])} actions={actions} now={() => NOW} />);

  const button = (id: string) => host.querySelector<HTMLButtonElement>(`button[data-decision="${id}"]`)!;

  return { host, actions, button };
}

describe('the permission card', () => {
  it('names who asks, writes code spans and counts down the agent’s own deadline', () => {
    expect(askerText(card, 'Claude')).toBe("Claude's general-purpose agent asks to use Bash");
    expect(askerText({ ...card, asker: { kind: 'main' } }, 'Codex')).toBe('Codex asks to use Bash');
    expect(html(<>{codeSpans('Allow `npm test *` here')}</>)).toBe('Allow <code>npm test *</code> here');
    expect([timeLeft(NOW + 102_000, NOW), timeLeft(NOW + 500, NOW), timeLeft(NOW, NOW)]).toEqual(['1:42', '0:01', null]);
  });

  it('draws the call, Allow once first and primary, the lasting grant as emphasis, the Deny with its reason, and the Console for the choices it leaves out', () => {
    const { host } = drawn();

    expect(host.querySelector('.permission-asker')?.textContent).toBe("Claude's general-purpose agent asks to use Bash");
    expect(host.querySelector('.permission-countdown')?.textContent).toBe('Ends in 1:42');
    expect(host.querySelector('.permission-summary')?.textContent).toBe('npm test -- --run packages/web');
    expect([...host.querySelectorAll('.request-actions button')].map((one) => [one.textContent, ['primary', 'emphasis', 'danger'].filter((name) => one.classList.contains(name))])).toEqual([
      ['Allow once', ['primary']],
      ['Allow npm test * in this project', ['emphasis']],
    ]);
    expect(host.querySelector<HTMLInputElement>('.permission-deny input')?.value).toBe('Use pnpm');
    expect(host.querySelector('.permission-more')?.textContent).toBe('More choices…');
  });

  it('sends Allow once and a Deny at once, and Allow always only on its second press, which a press elsewhere or a changed card disarms', async () => {
    const { host, actions, button } = drawn();

    await act(async () => button('once').click());
    await act(async () => button('no').click());
    expect(actions.answerPermission.mock.calls).toEqual([
      ['L:3', 'once'],
      ['L:3', 'no'],
    ]);

    await act(async () => button('always').click());
    expect(button('always').textContent).toBe('Press again: Allow npm test * in this project');
    expect(host.querySelector('.permission-armed')).not.toBeNull();
    expect(actions.answerPermission).toHaveBeenCalledTimes(2);

    // A press elsewhere disarms it.
    await act(() => void host.querySelector('.permission-summary')!.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    expect(button('always').textContent).toBe('Allow npm test * in this project');

    await act(async () => button('always').click());
    await act(async () => button('always').click());
    expect(actions.answerPermission).toHaveBeenLastCalledWith('L:3', 'always');
  });

  it('shows only the decision pressed as working, after a second and under its own label, and takes no other press until the server answers', async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());

    const { host, actions, button } = drawn();
    let answer!: (why: string | null) => void;

    actions.answerPermission.mockImplementation(() => new Promise<string | null>((resolve) => (answer = resolve)));
    await act(async () => button('once').click());
    expect([button('once').ariaBusy, button('once').textContent]).toEqual([null, 'Allow once']);
    await vi.advanceTimersByTimeAsync(WORKING_MS);
    expect([button('once'), button('no')].map((one) => [one.ariaBusy, one.textContent])).toEqual([['true', 'Allow once'], [null, 'Deny']]);
    expect([...host.querySelectorAll<HTMLButtonElement>('.request-button')].every((one) => one.disabled)).toBe(true);
    await act(async () => button('no').click());
    expect(actions.answerPermission).toHaveBeenCalledTimes(1);

    await act(async () => answer('This prompt has changed. Answer the card again.'));
    expect(button('once').ariaBusy).toBeNull();
    expect(button('once').disabled).toBe(false);
    expect(host.querySelector('.permission-refused')!.textContent).toBe('This prompt has changed. Answer the card again.');
  });

  it('keeps "Press again" on an armed decision while its answer is out, whatever else is pressed, and drops it once refused', async () => {
    let view!: ReturnType<typeof drawn>;

    // The effects of the first draw run before the first press.
    await act(async () => void (view = drawn()));

    const { host, actions, button } = view;
    let answer!: (why: string | null) => void;

    actions.answerPermission.mockImplementation(() => new Promise<string | null>((resolve) => (answer = resolve)));
    await act(async () => button('always').click());
    await act(async () => button('always').click());
    await act(() => void host.querySelector('.permission-summary')!.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    expect([button('always').textContent, host.querySelector('.permission-armed') !== null]).toEqual(['Press again: Allow npm test * in this project', true]);
    await act(async () => answer('No.'));
    expect([button('always').textContent, host.querySelector('.permission-armed')]).toEqual(['Allow npm test * in this project', null]);
  });

  it('never takes a press as the confirmation once the card changed under the same decision, or after the focus moved away', async () => {
    const host = document.createElement('div');
    const { actions, button } = drawn(card, () => {}, host);

    await act(async () => button('always').click());
    // The keyboard moves the focus to the Deny field and back.
    await act(async () => void host.querySelector('.permission-deny input')!.dispatchEvent(new FocusEvent('focusin', { bubbles: true })));
    await act(async () => button('always').click());
    expect(actions.answerPermission).not.toHaveBeenCalled();
    expect(button('always').textContent).toBe('Press again: Allow npm test * in this project');

    // The same decision now saves another rule: armed for the old one, it arms again.
    let now = drawn(card, () => {}, host);

    await act(async () => void (now = drawn({ ...card, decisions: card.decisions.map((one) => (one.id === 'always' ? { ...one, label: 'Allow `npm *` in this project' } : one)) }, () => {}, host)));
    await act(async () => now.button('always').click());
    expect(now.actions.answerPermission).not.toHaveBeenCalled();
    expect(now.button('always').textContent).toBe('Press again: Allow npm * in this project');

    // Armed, changed and changed back to the very card it was armed on: the next press only arms it again.
    const armedOn = { ...card, decisions: card.decisions.map((one) => (one.id === 'always' ? { ...one, label: 'Allow `npm *` in this project' } : one)) };

    await act(async () => void (now = drawn({ ...armedOn, notNow: 'Reading the terminal…', reading: true }, () => {}, host)));
    await act(async () => void (now = drawn(armedOn, () => {}, host)));
    await act(async () => now.button('always').click());
    expect(now.actions.answerPermission).not.toHaveBeenCalled();
    expect(now.button('always').textContent).toBe('Press again: Allow npm * in this project');
    await act(async () => now.button('always').click());
    expect(now.actions.answerPermission).toHaveBeenCalledWith('L:3', 'always');
  });

  it("keeps the Deny reason as typed when the card draws again, and shows the server's refusal in the card", async () => {
    const { host, actions, button } = drawn();
    const field = host.querySelector<HTMLInputElement>('.permission-deny input')!;

    field.value = 'Use pnpm instead';
    await act(async () => button('always').click());
    expect(field.value).toBe('Use pnpm instead');

    actions.answerPermission.mockResolvedValueOnce('This prompt is already answered.');
    await act(async () => button('once').click());
    expect(host.querySelector('.permission-refused')?.textContent).toBe('This prompt is already answered.');
  });

  it('holds "Reading the terminal…" for 300 ms, with no answers meanwhile', async () => {
    vi.useFakeTimers();
    let host!: HTMLElement;

    await act(async () => void ({ host } = drawn({ ...card, notNow: 'Reading the terminal…', reading: true })));
    expect([host.querySelector('.permission-not-now'), host.querySelectorAll('button[data-decision]').length]).toEqual([null, 0]);
    await act(async () => void vi.advanceTimersByTime(READ_DELAY_MS));
    expect(host.querySelector('.permission-not-now')?.textContent).toBe('Reading the terminal…');
  });

  it('keeps Show less on an opened command when the terminal screen took its place and it comes back', async () => {
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(200);
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(60);
    onTestFinished(() => void vi.restoreAllMocks());

    const host = document.createElement('div');
    const toggle = () => host.querySelector('.permission-toggle')?.textContent;

    await act(async () => void drawn(card, () => {}, host));
    expect(toggle()).toBe('Show more');
    await act(async () => {
      host.querySelector<HTMLDetailsElement>('.permission-toggle')!.open = true;
      host.querySelector('.permission-toggle')!.dispatchEvent(new Event('toggle'));
    });
    expect(toggle()).toBe('Show less');
    await act(async () => void drawn({ ...card, notNow: 'Answer in the Console.', detail: ' Bash command' }, () => {}, host));
    expect(toggle()).toBeUndefined();
    await act(async () => void drawn(card, () => {}, host));
    expect(toggle()).toBe('Show less');
  });

  it('shows why the page cannot answer now, with the screen and no answers, and no Console link where the session has none', () => {
    const { host } = drawn({ ...card, notNow: "Volant Code's answer stopped partway. Finish the answer in the Console.", detail: ' Bash command\n ❯ 1. Yes\n   2. No' }, null);

    expect(host.querySelector('.permission-not-now')?.textContent).toBe("Volant Code's answer stopped partway. Finish the answer in the Console.");
    expect(host.querySelector('.permission-screen')?.textContent).toContain('❯ 1. Yes');
    expect(host.querySelectorAll('button[data-decision]')).toHaveLength(0);
    expect(host.querySelector('.permission-countdown')).toBeNull();
    expect(host.querySelector('.permission-more')).toBeNull();
  });
});

describe("a message Volant Code holds for the operator's Allow", () => {
  const request: ServerRequest = { kind: 'message-approval', id: 7, machine: 'laptop', target: 's-51', summary: 'Run the Linux build.', detail: 'Run the Linux build.\nThen report.', since: NOW };

  async function held(refusal: string | null = null) {
    const host = document.createElement('div');
    const answer = vi.fn(async (): Promise<string | null> => refusal);

    document.body.append(host);
    // Mounted under act, so the card's first effects ran before the first press, as they have in a browser.
    await act(() => void mount(host, <ServerRequestView request={request} values={new Map()} answer={answer} requestValue={vi.fn()} now={() => NOW} />));

    return { host, answer, button: (id: string) => host.querySelector<HTMLButtonElement>(`button[data-decision="${id}"]`)! };
  }

  it('asks whether the work item may message the environment, names the session it goes to and shows the message, with Allow for this work item as its primary action', async () => {
    const { host } = await held();

    expect(host.querySelector('.permission-asker')?.textContent).toBe('Let sessions of this work item message sessions on laptop?');
    expect(host.querySelector('.permission-why')?.textContent).toBe('To laptop:s-51');
    expect(host.querySelector('.permission-summary')?.textContent).toBe('Run the Linux build.');
    expect(host.querySelector('.permission-detail pre')?.textContent).toBe('Run the Linux build.\nThen report.');
    expect([...host.querySelectorAll('.request-actions button')].map((one) => [one.textContent, ['primary', 'emphasis'].filter((name) => one.classList.contains(name))])).toEqual([
      ['Allow for this work item', ['primary']],
      ['Deny', []],
    ]);
    expect(host.querySelector('.permission-countdown')).toBeNull();
    expect(host.querySelector('.permission-more')).toBeNull();
  });

  it('sends Allow and Deny on their first press and shows a refusal in the card', async () => {
    const { host, answer, button } = await held();

    await act(async () => button('allow').click());
    expect(host.querySelector('.permission-armed')).toBeNull();
    await act(async () => button('deny').click());
    expect(answer.mock.calls).toEqual([
      [7, 'allow'],
      [7, 'deny'],
    ]);

    const refused = await held('This message was already answered.');

    await act(async () => refused.button('deny').click());
    expect(refused.host.querySelector('.permission-refused')?.textContent).toBe('This message was already answered.');
  });
});

describe("a new work item Volant Code holds for the operator's Allow", () => {
  const request: ServerRequest = { kind: 'new-approval', id: 8, machine: 'laptop', options: 'Codex · gpt-5.5, in D:/git/app, titled "Linux build"', summary: 'Run the Linux build.', detail: null, since: NOW };

  it('asks whether the work item may start work items there, says where and how it runs, and sends Allow on its first press', async () => {
    const host = document.createElement('div');
    const answer = vi.fn(async (): Promise<string | null> => null);

    document.body.append(host);
    await act(() => void mount(host, <ServerRequestView request={request} values={new Map()} answer={answer} requestValue={vi.fn()} now={() => NOW} />));

    expect(host.querySelector('.permission-asker')?.textContent).toBe('Let sessions of this work item start work items on laptop?');
    expect(host.querySelector('.permission-why')?.textContent).toBe('On laptop: Codex · gpt-5.5, in D:/git/app, titled "Linux build"');
    expect(host.querySelector('.permission-summary')?.textContent).toBe('Run the Linux build.');
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-decision="allow"]')!.click());
    expect(answer.mock.calls).toEqual([[8, 'allow']]);
  });
});
