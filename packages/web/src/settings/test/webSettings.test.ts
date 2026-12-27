import { describe, expect, it } from 'vitest';
import { Store } from '../../shell/store.js';
import { webSettings } from '../webSettings.js';

const hello = (settings?: { focusMode?: boolean; messageTimes?: boolean; iframeBrowser?: boolean; dictation?: string; holdToTalk?: boolean; holdToTalkKey?: string; language?: string; scheme?: 'system' | 'light' | 'dark'; background?: Record<'light' | 'dark', { dim: number; blur: number; image: string | null }>; appearance?: typeof APPEARANCE }) => ({ type: 'hello' as const, scope: null, sessions: [], items: [], more: false, state: null, artifacts: [], ...(settings === undefined ? {} : { settings }) });

const APPEARANCE = { href: 'appearance-0123456789abcdef.css', tokens: { light: null, dark: 'appearance-tokens-fedcba9876543210.json' }, failures: [] };
const BACKGROUND = { light: { dim: 70, blur: 30, image: null }, dark: { dim: 60, blur: 24, image: 'v1' } };

describe('the web settings slice', () => {
  it('takes the settings of a hello, keeping the fold and message times a hello leaves out, the color scheme, the background and the theme stylesheet, the hold-to-talk key, but not embedded link tabs or hold to talk, and all from a settings event', () => {
    const shown = webSettings(new Store());

    expect(shown.get()).toEqual({ focusMode: true, messageTimes: false, iframeBrowser: false, dictation: null, holdToTalk: false, holdToTalkKey: 'Ctrl+Space', language: null, scheme: null, background: null, appearance: null });
    shown.apply(hello({ focusMode: true, messageTimes: true, iframeBrowser: true, dictation: 'speech', holdToTalk: true, holdToTalkKey: 'F8', language: 'en', scheme: 'dark', background: BACKGROUND, appearance: APPEARANCE }));
    expect(shown.get()).toEqual({ focusMode: true, messageTimes: true, iframeBrowser: true, dictation: 'speech', holdToTalk: true, holdToTalkKey: 'F8', language: 'en', scheme: 'dark', background: BACKGROUND, appearance: APPEARANCE });
    expect(shown.holdToTalkKey()).toBe('F8');
    expect(shown.scheme()).toBe('dark');
    expect(shown.background()).toEqual(BACKGROUND);
    expect(shown.appearance()).toEqual(APPEARANCE);
    expect(shown.holdToTalk()).toBe(true);
    expect(shown.iframeBrowser()).toBe(true);
    shown.apply(hello());
    expect(shown.get()).toEqual({ focusMode: true, messageTimes: true, iframeBrowser: false, dictation: 'speech', holdToTalk: false, holdToTalkKey: 'F8', language: 'en', scheme: 'dark', background: BACKGROUND, appearance: APPEARANCE });
    shown.apply({ type: 'settings', settings: { iframeBrowser: true, holdToTalk: true } });
    // A settings event that leaves Focus mode, the scheme or the key out is the default: on, System or Ctrl+Space.
    expect(shown.get()).toEqual({ focusMode: true, messageTimes: false, iframeBrowser: true, dictation: null, holdToTalk: true, holdToTalkKey: 'Ctrl+Space', language: 'system', scheme: 'system', background: null, appearance: null });
    // Another event leaves them.
    shown.apply({ type: 'scope', scope: null });
    expect(shown.iframeBrowser()).toBe(true);
  });
});
