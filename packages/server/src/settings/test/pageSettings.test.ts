import { describe, expect, it } from 'vitest';
import type { ViewSettings, WebSettings } from '@volant/domain/settings/settings';
import { DEFAULT_SETTINGS } from '../../test/harnesses.js';
import { PageEvents } from '../../page/pageEvents.js';
import { PageSettings } from '../pageSettings.js';

function setup() {
  const pages = new Set(['p1', 'p2']);
  const pageEvents = new PageEvents({ isPage: (key) => pages.has(key), now: () => 0 });
  let web: WebSettings = { ...DEFAULT_SETTINGS.web, focusMode: true, messageTimes: false, iframeBrowser: true, holdToTalk: true, appearance: { scheme: 'dark', theme: { light: '', dark: 'monokai' } }, background: { light: { dim: 70, blur: 30 }, dark: { dim: 40, blur: 12 } } };
  let images: { light: string | null; dark: string | null } = { light: null, dark: null };
  let appearance: ViewSettings['appearance'] = { href: 'appearance-0123456789abcdef.css', tokens: { light: null, dark: 'appearance-tokens-fedcba9876543210.json' }, failures: [] };
  const settings = new PageSettings(pageEvents, () => web, () => images, () => appearance);
  const open = (key: string) => {
    const frames: Array<{ type: string; [field: string]: unknown }> = [];

    pageEvents.open(key, (frame) => frames.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!) as { type: string }));
    return frames;
  };

  return { settings, open, pages, setWeb: (next: Partial<WebSettings>) => void (web = { ...web, ...next }), setImages: (next: typeof images) => void (images = next), setAppearance: (next: typeof appearance) => void (appearance = next) };
}

describe('PageSettings', () => {
  it("puts the page's view settings, and only those, in each hello", () => {
    const { open } = setup();

    expect(open('p1')[0]!['settings']).toEqual({ focusMode: true, messageTimes: false, iframeBrowser: true, dictation: 'browser-dictation', holdToTalk: true, holdToTalkKey: 'Ctrl+Space', language: 'system', scheme: 'dark', background: { light: { dim: 70, blur: 30, image: null }, dark: { dim: 40, blur: 12, image: null } }, appearance: { href: 'appearance-0123456789abcdef.css', tokens: { light: null, dark: 'appearance-tokens-fedcba9876543210.json' }, failures: [] } });
  });

  it("sends every page its view settings as they are now on a reload, and its Settings settings-reloaded", () => {
    const { settings, open, pages, setWeb, setAppearance } = setup();
    const page = open('p1');
    const closing = open('p2');

    // A stream whose page key closed gets neither.
    pages.delete('p2');
    setWeb({ focusMode: false, holdToTalk: false, appearance: { scheme: 'light', theme: { light: '', dark: '' } } });
    setAppearance({ href: null, tokens: { light: null, dark: null }, failures: [] });
    settings.reloaded();

    expect(page.slice(1)).toMatchObject([{ type: 'settings', settings: { focusMode: false, messageTimes: false, iframeBrowser: true, holdToTalk: false, scheme: 'light', appearance: { href: null } } }, { type: 'settings-reloaded' }]);
    expect(closing.slice(1)).toEqual([]);
  });

  it("tells only every page's Settings to read the file again when only the file or a source's state changed", () => {
    const { settings, open } = setup();
    const page = open('p1');
    const other = open('p2');

    settings.fileChanged();

    expect(page.slice(1).map((frame) => frame.type)).toEqual(['settings-reloaded']);
    expect(other.slice(1).map((frame) => frame.type)).toEqual(['settings-reloaded']);
  });

  it("sends every page its view settings with each scheme's image version, and nothing to its Settings, when a background image changes", () => {
    const { settings, open, setImages } = setup();
    const page = open('p1');

    setImages({ light: null, dark: 'ba897a741c785036' });
    settings.viewsChanged();

    expect(page.slice(1)).toMatchObject([{ type: 'settings', settings: { focusMode: true, messageTimes: false, iframeBrowser: true, holdToTalk: true, background: { light: { dim: 70, blur: 30, image: null }, dark: { dim: 40, blur: 12, image: 'ba897a741c785036' } } } }]);
    expect(page).toHaveLength(2);
  });
});
