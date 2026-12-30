import { render } from 'preact';
import { act } from 'preact/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { t } from '../../language/pageTexts.js';
import { MicButton } from '../voiceControls.js';
import type { MicState } from '../voiceControls.js';
import { html } from '../../test/html.js';

const renderMicButton = (state: MicState): string => html(<MicButton state={state} start={() => undefined} stop={() => undefined} />);

const attr = (html: string, name: string): string | undefined => new RegExp(`${name}="([^"]*)"`).exec(html)?.[1];

describe('MicButton', () => {
  it('draws each state with its class, tooltip and accessible name', () => {
    const off = renderMicButton('off');
    const starting = renderMicButton('starting');
    const listening = renderMicButton('listening');

    expect(attr(off, 'class')).toBe('mic off');
    expect(attr(off, 'aria-pressed')).toBe('false');
    expect(attr(off, 'data-tip')).toBe(t('conversation.mic.off.tip'));
    expect(attr(off, 'aria-label')).toBe(`Mic off. ${t('conversation.mic.off.tip')}`);
    expect(off).toContain('codicon codicon-mic"');
    expect(off).not.toContain('mic-ring');
    expect(attr(starting, 'class')).toBe('mic starting');
    expect(attr(starting, 'aria-pressed')).toBe('true');
    expect(attr(starting, 'aria-busy')).toBe('true');
    expect(starting).toContain('codicon codicon-mic-filled"');
    expect(attr(starting, 'data-tip')).toBe(t('conversation.mic.starting.tip'));
    expect(starting).toContain('class="mic-ring"');
    expect(attr(listening, 'class')).toBe('mic listening');
    expect(attr(listening, 'aria-pressed')).toBe('true');
    expect(attr(listening, 'aria-label')).toBe(`Listening. ${t('conversation.mic.listening.tip')}`);
    expect(listening).toContain('codicon codicon-mic-filled"');
    expect(listening).not.toContain('mic-ring');
  });
  it('turns dictation on with a click while off, and off with a click while it starts or listens', () => {
    const host = document.createElement('div');
    const clicks = (state: MicState) => {
      const start = vi.fn();
      const stop = vi.fn();

      render(<MicButton state={state} start={start} stop={stop} />, host);
      host.querySelector('button')!.click();
      return [start.mock.calls.length, stop.mock.calls.length];
    };

    expect([clicks('off'), clicks('starting'), clicks('listening')]).toEqual([[1, 0], [0, 1], [0, 1]]);
  });

  it('is a disabled button while it takes nothing', () => {
    const host = document.createElement('div');
    const start = vi.fn();

    render(<MicButton state="off" start={start} stop={() => undefined} disabled />, host);
    host.querySelector('button')!.click();
    expect([host.querySelector('button')!.disabled, start.mock.calls.length]).toEqual([true, 0]);
  });

  it('names the actors: you dictate and Volant Code takes dictation, and never a voice process or a send on a pause', () => {
    expect(t('conversation.mic.listening.tip')).toContain('Volant Code is taking dictation');
    expect(t('conversation.mic.off.tip')).toContain('you send the message');

    for (const state of ['off', 'starting', 'listening'] as const) {
      expect(renderMicButton(state)).not.toMatch(/voice process|pause|another voice/i);
    }
  });
});
