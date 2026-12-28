import { describe, expect, it } from 'vitest';
import { FrameHistory } from '../frameHistory.js';

const page = (name: string) => `https://git.acme.example/${name}`;
/** A frame whose own links went to each of `names`. */
function visited(...names: string[]): FrameHistory {
  const history = new FrameHistory();
  names.forEach((name, i) => follow(history, name, i > 0));
  return history;
}
function follow(history: FrameHistory, name: string, adds = true): void {
  history.event(page(name), { type: 'begins' });
  history.event(page(name), { type: 'shows', adds });
  history.event(page(name), { type: 'ends' });
}
/** The host's Back or Forward, whose load Chrome reports as a replaced entry. */
function step(history: FrameHistory, by: -1 | 1): string | null {
  const url = history.steps(by);
  if (url !== null) follow(history, url.slice(page('').length), false);
  return url;
}
const at = (history: FrameHistory) => {
  const place = history.place()!;
  return [place.at.slice(page('').length), place.back, place.forward];
};

describe("a link tab's history", () => {
  it('goes back and forward through the pages its frame showed, and drops those ahead once the page goes elsewhere', () => {
    expect(new FrameHistory().place()).toBeNull();
    const history = visited('a', 'b', 'c');
    expect(at(history)).toEqual(['c', true, false]);
    expect(step(history, 1)).toBeNull();
    step(history, -1); step(history, -1);
    expect(at(history)).toEqual(['a', false, true]);
    expect(history.steps(-1)).toBeNull();
    step(history, 1);
    expect(at(history)).toEqual(['b', true, true]);
    follow(history, 'd');
    expect(at(history)).toEqual(['d', true, false]);
  });
  it("takes a replaced entry in place, and the page's own Back as a move to the entry it has", () => {
    const history = visited('a', 'b', 'c');
    history.event(page('b'), { type: 'moves', adds: false });
    expect(at(history)).toEqual(['b', true, true]);
    expect(step(history, 1)).toBe(page('c'));
    history.event(page('c?tab=files'), { type: 'moves', adds: false });
    expect(at(history)).toEqual(['c?tab=files', true, false]);
    history.event(page('c?tab=files#x'), { type: 'moves', adds: true });
    step(history, -1);
    expect(at(history)).toEqual(['c?tab=files', true, true]);
  });
  it('keeps the list until a load the host started shows, so one stopped or given up changes nothing', () => {
    const history = visited('a', 'b', 'c');
    step(history, -1);
    history.loads(page('slow')); history.event(page('slow'), { type: 'begins' });
    expect(history.place()).toMatchObject({ at: page('b'), loading: true });
    history.stops(false);
    expect(at(history)).toEqual(['b', true, true]);
    history.steps(-1); history.event(page('a'), { type: 'begins' }); history.event(page('a'), { type: 'fails', error: 'net::ERR_ABORTED' });
    expect(at(history)).toEqual(['b', true, true]);
    expect(history.place()?.loading).toBe(false);
    // The abort of the load before comes ahead of the new one's beginning.
    history.event(page('x'), { type: 'begins' }); history.steps(1); history.event(page('x'), { type: 'fails', error: 'net::ERR_ABORTED' });
    follow(history, 'c', false);
    expect(at(history)).toEqual(['c', true, false]);
    // The page's own navigation in place of the host's.
    history.steps(-1); history.event(page('b'), { type: 'begins' }); history.event(page('b'), { type: 'fails', error: 'net::ERR_ABORTED' }); follow(history, 'd');
    expect(at(history)).toEqual(['d', true, false]);
    expect(step(history, -1)).toBe(page('c'));
  });
  it('gives a page that failed its own entry, so Back returns to the last one that showed, and loads it again in place', () => {
    const history = visited('a', 'b');
    const refused = 'net::ERR_BLOCKED_BY_RESPONSE';
    history.event(page('login'), { type: 'begins' }); history.event(page('login'), { type: 'fails', error: refused });
    expect(history.place()).toEqual({ at: page('login'), refused: true, error: refused, back: true, forward: false, loading: false });
    history.loads(page('login')); history.event(page('login'), { type: 'begins' }); history.event(page('login'), { type: 'fails', error: refused });
    expect(step(history, -1)).toBe(page('b'));
    expect(history.place()).toEqual({ at: page('b'), refused: false, back: true, forward: true, loading: false });
  });
  it('adds an address the host loads, where it redirects to, and one that only changes the fragment', () => {
    const history = visited('a');
    history.loads(page('typed')); history.event(page('typed'), { type: 'begins' }); history.event(page('home'), { type: 'shows', adds: false });
    expect(at(history)).toEqual(['home', true, false]);
    history.loads(page('home#c1')); history.event(page('home#c1'), { type: 'moves', adds: false });
    expect(step(history, -1)).toBe(page('home'));
    expect(step(history, -1)).toBe(page('a'));
  });
  it('keeps the address of a first load the host stopped, to load again', () => {
    const history = new FrameHistory();
    history.event(page('slow'), { type: 'begins' });
    expect(history.place()).toEqual({ at: page('slow'), refused: false, back: false, forward: false, loading: true });
    history.stops(true);
    expect(history.place()).toMatchObject({ at: page('slow'), loading: false });
    history.loads(page('slow')); follow(history, 'slow', false);
    expect(at(history)).toEqual(['slow', false, false]);
    // On an error page the page that was being loaded takes the failed one's place.
    history.event(page('down'), { type: 'begins' }); history.event(page('down'), { type: 'fails', error: 'net::ERR_CONNECTION_REFUSED' });
    history.event(page('next'), { type: 'begins' }); history.stops(true);
    expect(history.place()).toMatchObject({ at: page('next'), refused: false, loading: false });
  });
});
