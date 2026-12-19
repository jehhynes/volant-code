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
  it('stamps every timed item with message details on, and otherwise only the first after a day divider', () => {
    expect([stamped(true, true, false), stamped(true, false, true), stamped(true, false, false), stamped(false, true, true)]).toEqual([true, true, false, false]);
  });

  it('puts Show less first, then the time, then the marks, a hovered time where asked, and nothing with none', () => {
    expect(html(<MetaLine marks={[<b>x</b>, null]} lead={<i>l</i>} at={at} shown />)).toMatch(/^<div class="meta"><i>l<\/i><time class="stamp" datetime="[^"]+" data-tip="2026-11-20 09:05:07 [^"]+">9:05 AM<\/time><span class="meta-marks"><b>x<\/b><\/span><\/div>$/);
    expect(html(<MetaLine marks={[<b>x</b>]} at={at} shown={false} hover="first" />)).toMatch(/^<div class="meta"><time class="hover-time"[^>]+>9:05 AM<\/time><span class="meta-marks"><b>x<\/b><\/span><\/div>$/);
    expect(html(<MetaLine marks={[<b>x</b>]} at={at} shown={false} hover="last" />)).toMatch(/^<div class="meta"><span class="meta-marks"><b>x<\/b><\/span><time class="hover-time"[^>]+>9:05 AM<\/time><\/div>$/);
    expect(html(<MetaLine marks={[<b>x</b>]} at={at} shown={false} />)).toBe('<div class="meta"><span class="meta-marks"><b>x</b></span></div>');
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

    expect(text({ on: 'permission', requestId: 'L:1' })).toBe('<span class="delivery held" role="status"><span class="codicon codicon-watch" aria-hidden="true"></span><span>Waits for your answer to the permission prompt</span></span>');
    expect(text({ on: 'queue' })).toContain('<span>Waits behind an earlier message</span>');
    expect(text({ on: 'session', reason: 'a menu is open in the terminal' })).toContain('<span>Waits: a menu is open in the terminal</span>');
    expect(deliveryMark({ ...message, delivery: 'sent', hold: { on: 'queue' } })).toBeNull();
    expect(deliveryMark(message)).toBeNull();
    // Open console where the session has one, but not for a message that waits behind another.
    expect(html(deliveryMark({ ...message, hold: { on: 'session', reason: 'a menu is open in the terminal' } }, undefined, () => {}))).toContain('data-action="open-console"');
    expect(html(deliveryMark({ ...message, hold: { on: 'queue' } }, undefined, () => {}))).not.toContain('open-console');
  });
});
