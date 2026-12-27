import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PSEUDO } from '@volant/shared/language/language';
import { t } from '../language/pageTexts.js';
import { startPage } from '../main.js';
import { showToast } from '../shell/toast.js';
import { LINK_KINDS } from './linkKinds.js';
import { FakeSource, listGroup, listRow, scope, serverAnswer, session } from './pageFixtures.js';
import { rendered } from './rendered.js';

let root: HTMLElement;
const reload = vi.fn();

const start = () => {
  const fetch = vi.fn(async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init), text: async () => '' }) as unknown as Response);
  const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, reload });

  return { page, source: FakeSource.last! };
};
const hello = async (source: FakeSource, language: string): Promise<void> => {
  source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1)])], scope, sessions: [session()], items: [], more: false, state: null, artifacts: [], settings: { language } });
  await rendered();
};
const cards = (): string[] => [...root.querySelectorAll('#toast .toast-text')].map((card) => card.textContent!);

beforeEach(() => {
  root = document.createElement('div');
  document.body.replaceChildren(root);
  reload.mockClear();
});

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

it('offers a reload, and never reloads by itself, when the server names another language, and takes the offer back with the choice', async () => {
  const { page, source } = start();
  const offer = t('common.languageNeedsReload.note');

  await hello(source, 'system');
  expect(cards()).toEqual([]);

  // Settings changed the language on some device.
  showToast('Update ready', 'primary', { sticky: true });
  source.emit('settings', { settings: { language: PSEUDO } });
  await rendered();
  expect(cards()).toEqual(['Update ready', offer]);

  // Changed back, only its own card goes.
  source.emit('settings', { settings: { language: 'en' } });
  await rendered();
  expect(cards()).toEqual(['Update ready']);
  expect(reload).not.toHaveBeenCalled();
  page.close();
});

it('offers the reload once from a hello too, as after a reconnect or on a page kept with an older choice, whose button reloads', async () => {
  const { page, source } = start();

  await hello(source, PSEUDO);
  expect(cards()).toEqual([t('common.languageNeedsReload.note')]);

  // Dismissed, it stays away while the choice stays.
  root.querySelector<HTMLElement>('[data-action="toast-dismiss"]')!.click();
  await rendered();
  await hello(source, PSEUDO);
  expect(cards()).toEqual([]);

  await hello(source, 'en');
  await hello(source, PSEUDO);
  root.querySelector<HTMLElement>('[data-action="toast-action"]')!.click();
  expect(reload).toHaveBeenCalledOnce();
  page.close();
});
