import { afterEach, describe, expect, it, vi } from 'vitest';
import { deliveryMark, HoverTime, MetaLine, stamped, voiceMark } from '../messageMeta.js';
import type { MessageView } from '@volant/shared/routes/conversationRoutes';
import { html } from '../../test/html.js';

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

const at = new Date(2026, 10, 20, 9, 5, 7).getTime();

describe('the message meta line the web page draws', () => {
  it('shows every timed item\'s line with message details on, and none otherwise', () => {
    expect([stamped(true, true), stamped(true, false), stamped(false, true)]).toEqual([true, false, false]);
  });

  it('puts the marks first, then Show less, then the time, a hovered time where asked, a line shown while hovered marked so, and nothing with none', () => {
    expect(html(<MetaLine marks={[<b>x</b>, null]} toggle={<i>l</i>} at={at} shown />)).toMatch(/^<div class="meta"><span class="meta-marks"><b>x<\/b><\/span><i>l<\/i><time class="stamp" datetime="[^"]+" data-tip="2026-11-20 09:05:07 [^"]+">9:05 AM<\/time><\/div>$/);
    expect(html(<MetaLine marks={[<b>x</b>]} at={at} shown={false} hover />)).toMatch(/^<div class="meta hover-meta"><span class="meta-marks"><b>x<\/b><\/span><time class="hover-time"[^>]+>9:05 AM<\/time><\/div>$/);
    expect(html(<MetaLine marks={[<b>x</b>]} at={at} shown={false} />)).toBe('<div class="meta hover-meta"><span class="meta-marks"><b>x</b></span></div>');
    expect(html(<MetaLine marks={[null]} at={at} shown={false} />)).toBe('');
  });

  it('writes the time an item shows while hovered as a shown time reads, with no tooltip', () => {
    expect(html(<HoverTime at={at} />)).toMatch(/^<time class="hover-time" datetime="[^"]+">9:05 AM<\/time>$/);
  });

  it('marks a dictated message only with message details on', () => {
    expect(voiceMark({ origin: 'voice' }, false)).toBeNull();
    expect(voiceMark({ origin: 'typed' }, true)).toBeNull();
    expect(html(voiceMark({ origin: 'voice' }, true))).toBe('<span class="voice-mark" data-tip="Dictated"><span class="codicon codicon-mic" aria-hidden="true"></span><span>dictated</span></span>');
  });

  it("says why an unsent message waits, and nothing once it is no longer open", () => {
    const message = { type: 'message', id: 'm-1', delivery: 'open' } as MessageView;
    const text = (hold: NonNullable<MessageView['hold']>) => html(deliveryMark({ ...message, hold }));

    expect(text({ on: 'permission', requestId: 'L:1' })).toBe('<span class="delivery held" role="status"><span class="codicon codicon-watch" aria-hidden="true"></span><span>Not sent yet: first answer the permission prompt</span></span>');
    expect(text({ on: 'queue' })).toContain('<span>Not sent yet: an earlier message will be sent first</span>');
    expect(text({ on: 'session', reason: 'a menu is open in the terminal' })).toContain('<span>Not sent yet: a menu is open in the terminal</span>');
    expect(deliveryMark({ ...message, delivery: 'sent', hold: { on: 'queue' } })).toBeNull();
    expect(deliveryMark(message)).toBeNull();
    // Open console where the session has one, but not for a message that waits behind another.
    expect(html(deliveryMark({ ...message, hold: { on: 'session', reason: 'a menu is open in the terminal' } }, undefined, () => {}))).toContain('data-action="open-console"');
    expect(html(deliveryMark({ ...message, hold: { on: 'queue' } }, undefined, () => {}))).not.toContain('open-console');
  });

  it('writes why a delivery is not confirmed or uncertain beside its mark, where one is known', () => {
    const message = { type: 'message', id: 'm-1' } as MessageView;

    expect(html(deliveryMark({ ...message, delivery: 'unconfirmed', error: 'Not seen.' }))).toBe('<span class="delivery uncertain">Not confirmed: Not seen.</span>');
    expect(html(deliveryMark({ ...message, delivery: 'uncertain', error: 'Not seen.' }))).toBe('<span class="delivery uncertain">uncertain: Not seen.</span>');
    expect(html(deliveryMark({ ...message, delivery: 'unconfirmed' }))).toBe('<span class="delivery uncertain">Not confirmed</span>');
  });
});
