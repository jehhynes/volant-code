import { beforeEach, describe, expect, it } from 'vitest';
import { device } from '../deviceStorage.js';
import { KEYS_OF, moveKeptKeys } from '../keptKeys.js';

describe('the keys kept before environments', () => {
  beforeEach(() => localStorage.clear());

  it("move once to the page's own environment's ID, and a later environment with another ID takes none", () => {
    localStorage.setItem('volant.drafts', JSON.stringify({ '12': 'Half a message', 'env-b/3': 'Elsewhere' }));
    localStorage.setItem('volant.dictated', JSON.stringify([12, 'env-b/3']));
    localStorage.setItem('volant.cardDrafts', JSON.stringify([{ sessionId: 's1', card: 'c', asks: '[]', draft: { step: null, picks: {} } }]));
    localStorage.setItem('volant.tabs', JSON.stringify({ w12: { side: 'changes', tab: 'chat', parts: {} } }));
    localStorage.setItem('volant.artifactsSeen', JSON.stringify({ '12': { 'chat/a.md': 1 } }));

    moveKeptKeys(device, 'env-a');
    expect(JSON.parse(localStorage.getItem('volant.drafts')!)).toEqual({ 'env-a/12': 'Half a message', 'env-b/3': 'Elsewhere' });
    expect(JSON.parse(localStorage.getItem('volant.dictated')!)).toEqual(['env-a/12', 'env-b/3']);
    expect(JSON.parse(localStorage.getItem('volant.cardDrafts')!)).toMatchObject([{ sessionId: 'env-a/s1' }]);
    expect(Object.keys(JSON.parse(localStorage.getItem('volant.tabs')!) as object)).toEqual(['wenv-a/12']);
    expect(JSON.parse(localStorage.getItem('volant.artifactsSeen')!)).toEqual({ 'env-a/12': { 'chat/a.md': 1 } });
    expect(localStorage.getItem(KEYS_OF)).toBe('env-a');

    // A copy of the folder at the same address, with a new ID, finds nothing of the first's taken.
    localStorage.setItem('volant.drafts', JSON.stringify({ '7': 'Kept by an older page' }));
    moveKeptKeys(device, 'env-c');
    expect(JSON.parse(localStorage.getItem('volant.drafts')!)).toEqual({ '7': 'Kept by an older page' });
  });

  it("moves the composer's drafts kept by a bare ID to the environment's key", () => {
    const drafts = { drafts: { start: { text: 'Guidance', dictated: false, prompt: null, opId: 'op', fields: {}, sent: false } } };

    localStorage.setItem('volant.composerDrafts', JSON.stringify({ '12': drafts, 'ticket:env-a/3': drafts }));
    moveKeptKeys(device, 'env-a');
    expect(JSON.parse(localStorage.getItem('volant.composerDrafts')!)).toEqual({ 'env-a/12': drafts, 'ticket:env-a/3': drafts });
  });
});
