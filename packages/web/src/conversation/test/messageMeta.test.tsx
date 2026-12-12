import { afterEach, describe, expect, it, vi } from 'vitest';
import { COPIED_MS } from '../../shell/clipboard.js';
import { mount, unmount } from '../../shell/island.js';
import { CopyReply, deliveryMark, MetaLine, stamped, voiceMark } from '../messageMeta.js';
import type { MessageView } from '@volant/shared/routes/conversationRoutes';
import { html } from '../../test/html.js';

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

const at = new Date(2026, 10, 20, 9, 5, 7).getTime();

describe('the message meta line the web page draws', () => {
  it('stamps every timed item with message details on, and otherwise only the first after a day divider', () => {
    expect([stamped(true, true, false), stamped(true, false, true), stamped(true, false, false), stamped(false, true, true)]).toEqual([true, true, false, false]);
  });

  it('puts the marks left and the time right, or the time as the tooltip, and nothing with neither', () => {
    expect(html(<MetaLine marks={[<b>x</b>, null]} at={at} shown />)).toMatch(/^<div class="meta"><span class="meta-marks"><b>x<\/b><\/span><time class="stamp" datetime="[^"]+" title="2026-11-20 09:05:07 [^"]+">9:05 AM<\/time><\/div>$/);
    expect(html(<MetaLine marks={[<b>x</b>]} at={at} shown={false} />)).toMatch(/^<div class="meta" title="2026-11-20 09:05:07 [^"]+"><span class="meta-marks"><b>x<\/b><\/span><\/div>$/);
    expect(html(<MetaLine marks={[null]} at={at} shown={false} />)).toBe('');
  });

  it('marks a dictated message only with message details on', () => {
    expect(voiceMark({ origin: 'voice' }, false)).toBeNull();
    expect(voiceMark({ origin: 'typed' }, true)).toBeNull();
    expect(html(voiceMark({ origin: 'voice' }, true))).toBe('<span class="voice-mark" title="Dictated"><span class="codicon codicon-mic" aria-hidden="true"></span><span>dictated</span></span>');
  });

  it("says why an unsent message waits, and nothing once it is no longer open", () => {
    const message = { type: 'message', id: 'm-1', delivery: 'open' } as MessageView;
    const text = (hold: NonNullable<MessageView['hold']>) => html(deliveryMark({ ...message, hold }));

    expect(text({ on: 'permission', requestId: 'L:1' })).toBe('<span class="delivery held" role="status"><span class="codicon codicon-watch" aria-hidden="true"></span><span>Waits for your answer to the permission prompt</span></span>');
    expect(text({ on: 'queue' })).toContain('<span>Waits behind your earlier message</span>');
    expect(text({ on: 'session', reason: 'a menu is open in the terminal' })).toContain('<span>Waits: a menu is open in the terminal</span>');
    expect(deliveryMark({ ...message, delivery: 'sent', hold: { on: 'queue' } })).toBeNull();
    expect(deliveryMark(message)).toBeNull();
    // Open console where the session has one, but not for a message that waits behind another.
    expect(html(deliveryMark({ ...message, hold: { on: 'session', reason: 'a menu is open in the terminal' } }, undefined, () => {}))).toContain('data-action="open-console"');
    expect(html(deliveryMark({ ...message, hold: { on: 'queue' } }, undefined, () => {}))).not.toContain('open-console');
  });

  it('shows the copied indicator on CopyReply when copying succeeds, resets on repeat clicks, and stays unchanged on failure', async () => {
    vi.useFakeTimers();
    let ok = true;
    const host = document.createElement('div');

    document.body.append(host);
    mount(host, <CopyReply onCopy={async () => ok} />);

    const button = host.querySelector<HTMLButtonElement>('button.copy')!;
    const icon = () => button.querySelector('.codicon')!;

    button.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(button.classList.contains('copied')).toBe(true);
    expect(button.getAttribute('title')).toBe('Copied');
    expect(button.getAttribute('aria-label')).toBe('Copied');
    expect(icon().classList.contains('codicon-check')).toBe(true);

    await vi.advanceTimersByTimeAsync(COPIED_MS - 400);
    button.click();
    await vi.advanceTimersByTimeAsync(500);
    expect(button.classList.contains('copied')).toBe(true);

    await vi.advanceTimersByTimeAsync(COPIED_MS - 500);
    expect(button.classList.contains('copied')).toBe(false);
    expect(button.getAttribute('title')).toBe('Copy reply');
    expect(button.getAttribute('aria-label')).toBe('Copy reply to clipboard');
    expect(icon().classList.contains('codicon-copy')).toBe(true);

    ok = false;
    button.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(button.classList.contains('copied')).toBe(false);
    expect(icon().classList.contains('codicon-copy')).toBe(true);

    unmount(host);
  });
});
