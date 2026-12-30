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

it("lists a closed link that the row does not have again once the work item's kept tabs are back", () => {
  const links = linksSlice(new Store(), LINK_KINDS);
  const docs = 'https://docs.example.com/a';

  links.follow(listRow(1, { url: 'https://github.com/o/r/pull/7' }), false);
  links.restore(1, { open: [], closed: [docs], selected: '' });
  expect(links.closedLinks().map((one) => one.url)).toEqual([docs]);
  expect(links.tabs().map((one) => one.url)).not.toContain(docs);
});
