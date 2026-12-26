import { describe, expect, it } from 'vitest';
import { SETUP } from '@volant/shared/routes/pageEvents';
import { SetupOffer } from '../setupOffer.js';
import { migrated } from '../../test/migrated.js';

const config = (sources: string[] = [], playbooks: string[] = []) => ({ settings: { sources: Object.fromEntries(sources.map((name) => [name, {}])) }, playbooks: new Map(playbooks.map((name) => [name, {}])) }) as never;

/** An offer over `store`, with the page events it sent to its two pages. */
function setup(newInstall: boolean, store = migrated.open(), now = config()) {
  const sent: unknown[] = [];
  let hello: () => unknown = () => null;
  const offer = new SetupOffer(store.pageState, { register: (part) => void (hello = () => part.hello('p1')), pages: () => ['p1', 'p2'], notify: (key, event, payload) => void sent.push([key, event.name, payload]) }, now, newInstall);

  return { offer, sent, store, hello: () => hello() };
}

describe('SetupOffer', () => {
  it('offers setup on a new install only, through restarts until it ends, which every open page hears once', () => {
    expect(setup(false).hello()).toEqual({ setup: false });

    const first = setup(true);

    expect(first.hello()).toEqual({ setup: true });

    const restarted = setup(false, first.store);

    expect(restarted.hello()).toEqual({ setup: true });
    restarted.offer.end();
    restarted.offer.end();
    expect(restarted.hello()).toEqual({ setup: false });
    expect(restarted.sent).toEqual([['p1', SETUP.name, { offered: false }], ['p2', SETUP.name, { offered: false }]]);
    expect(setup(false, first.store).hello()).toEqual({ setup: false });
  });

  it('ends once settings hold a source or a playbook, and never starts on a new install whose settings do', () => {
    for (const filled of [config(['github']), config([], ['dev:fix'])]) {
      expect(setup(true, migrated.open(), filled).hello()).toEqual({ setup: false });

      const { offer, hello } = setup(true);

      offer.reloaded(config());
      expect(hello()).toEqual({ setup: true });
      offer.reloaded(filled);
      expect(hello()).toEqual({ setup: false });
      offer.reloaded(config());
      expect(hello()).toEqual({ setup: false });
    }
  });
});
