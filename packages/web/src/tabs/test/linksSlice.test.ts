import { expect, it } from 'vitest';
import { Store } from '../../shell/store.js';
import { LINK_KINDS } from '../../test/linkKinds.js';
import { listRow } from '../../test/pageFixtures.js';
import { linksSlice } from '../linksSlice.js';

it("keeps the link tabs of two environments' pool tickets with the same ticket ID apart", () => {
  const links = linksSlice(new Store(), LINK_KINDS);
  const pool = (url: string) => listRow(0, { workItemId: null, ticketId: 9, url });

  links.follow({ ...pool('https://desk.example.com/own'), links: [] }, false);
  expect(links.follow({ ...pool('https://desk.example.com/laptop'), links: [], environmentId: 'env-b' } as ReturnType<typeof pool>, false)).toBe(true);
  expect([links.tabs().map((one) => one.url), links.selected()]).toEqual([['https://desk.example.com/laptop'], 'https://desk.example.com/laptop']);
});

it("hands a pool ticket's link tabs to its work item, whose frames keep their number after it is left", () => {
  const links = linksSlice(new Store(), LINK_KINDS);
  const [ticket, docs] = ['https://desk.example.com/9', 'https://docs.example.com/a'];
  const pool = (ticketId: number) => listRow(0, { workItemId: null, ticketId, url: ticket });

  links.follow(pool(8), false);
  const other = links.frames();
  links.follow(pool(9), false);
  const frames = links.frames()!;
  expect([Number.isSafeInteger(frames), frames === other]).toEqual([true, false]);
  links.open(docs, 'ticket:9', 'Docs');
  links.located(docs, `${docs}#read`, false);
  links.close(ticket);
  // Another environment's work items show, as when the ticket is another environment's: the ticket's tabs stay.
  links.forgetItems();
  links.carry(42);
  const shown = () => [links.item(), links.frames(), links.tabs().map((one) => one.url), links.closedLinks().map((one) => one.url), links.selected(), links.location(docs)?.at, links.carried(42)];
  const carried = [42, frames, [docs], [ticket], docs, `${docs}#read`, true];
  expect(shown()).toEqual(carried);
  expect(links.follow(listRow(42, { url: ticket }), false)).toBe(false);
  expect(shown()).toEqual(carried);

  links.follow(listRow(1), false, 0);
  expect([links.frames(), links.retire(1, () => new Set())]).toEqual([1, [frames]]);
  links.follow(listRow(42, { url: ticket }), false, 1);
  expect(shown()).toEqual(carried);
});

it("lists a closed link that the row does not have again once the work item's kept tabs are back", () => {
  const links = linksSlice(new Store(), LINK_KINDS);
  const docs = 'https://docs.example.com/a';

  links.follow(listRow(1, { url: 'https://github.com/o/r/pull/7' }), false);
  links.restore(1, { open: [], closed: [docs], selected: '' });
  expect(links.closedLinks().map((one) => one.url)).toEqual([docs]);
  expect(links.tabs().map((one) => one.url)).not.toContain(docs);
});
