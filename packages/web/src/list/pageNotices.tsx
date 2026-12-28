// The notices the page works out itself, about what it reaches: each added environment it cannot
// reach, the `127.0.0.1` page's paired environments, and the checked projects' managing environments; the bell lists them (noticeBell.tsx), and
// the list's one line under its header says whose work items are not shown, with Why?, which opens the bell on them.
import type { VNode } from 'preact';
import { environmentName } from '../connection/environment.js';
import type { EnvironmentClient, PageEnvironments } from '../connection/environments.js';
import { useSlice } from '../shell/store.js';
import type { Store } from '../shell/store.js';
import { environmentState } from './environmentsDialog.js';
import type { EnvironmentsDialog, Unreached } from './environmentsDialog.js';
import type { ListSlice } from './listSlice.js';
import type { LocalAction, LocalNotice } from './noticeBell.js';

/** Names as a sentence lists them: `a`, `a and b`, `a, b and c`. */
export const listed = (names: readonly string[]): string => (names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}`);

/** The `127.0.0.1` page's notice's ID. */
const UNREACHED = 'unreached';

/** What the list's line says: the environments whose work items are not shown with a notice in the bell, then those still connecting or pairing. */
export interface HiddenLine {
  readonly failed: readonly { readonly name: string; readonly id: string }[];
  readonly pending: readonly { readonly name: string; readonly pairing: boolean }[];
}

export interface PageNoticesDeps {
  environments: Pick<PageEnvironments, 'all'>;
  dialog: Pick<EnvironmentsDialog, 'get' | 'listed' | 'unreached' | 'open' | 'openTailnet'>;
  list: Pick<ListSlice, 'projectNotices' | 'hiddenEnvironments'>;
  settings: { open(page?: string): void };
  now(): number;
}

/** Adds the page's notices: what the bell and the list's line show of them, the bell's opening from the line, and each notice's button. */
export function pageNotices(store: Store, deps: PageNoticesDeps) {
  const asked = store.own<'bellAsked', { readonly asked: number; readonly focus: string | null }>('bellAsked', { asked: 0, focus: null });
  /** When this page first saw each notice it shows; one that goes and comes back counts from its return. */
  const since = new Map<string, number>();
  const relayOf = (client: Pick<EnvironmentClient, 'environment'>) => deps.dialog.get().relays[client.environment.address];
  const others = () => deps.environments.all().filter((one) => !one.environment.own);
  /** Still connecting, or being paired through the page's own environment: no notice yet. */
  const pending = (client: EnvironmentClient): boolean => {
    const relay = relayOf(client);

    return ['live', 'connecting', 'reconnecting'].includes(client.link.view().state) || (relay !== undefined && 'asking' in relay);
  };
  const idOf = (address: string): string => `environment:${address}`;
  const machine = (client: EnvironmentClient) => ({ name: environmentName(client.environment), icon: client.link.icon() });

  const unreachedText = ({ names, page }: Unreached, here: string): string => {
    const several = names.length > 1;
    const start = `${listed(names)} ${several ? 'are' : 'is'} not reached from this page at ${here}, so ${several ? 'their' : 'its'} work items are not shown.`;

    return page === null ? `${start} This computer's page has no tailnet name now: check that Tailscale runs here and is on in Settings › Devices, then reload this page.` : `${start} Open ${page} to see them.`;
  };

  const current = (): Array<Omit<LocalNotice, 'at'>> => {
    const own = deps.environments.all().find((one) => one.environment.own);
    const environments = others()
      .filter((client) => !pending(client))
      .map((client) => {
        const relay = relayOf(client);
        const { label, fix } = environmentState(client.link.view());
        const why = relay !== undefined && 'error' in relay ? relay.error : fix === null ? label : `${label}. ${fix}`;
        const action: LocalAction = { kind: 'environments', label: 'Open Your environments' };

        return { id: idOf(client.environment.address), text: `${environmentName(client.environment)}'s work items are not shown. ${why}`, machine: machine(client), action };
      });
    const unreached = deps.dialog.unreached.get();
    const loopback =
      unreached.names.length === 0
        ? []
        : [{ id: UNREACHED, text: unreachedText(unreached, own?.environment.address ?? ''), machine: null, action: unreached.page === null ? null : ({ kind: 'tailnet', label: 'Open' } as const) }];
    const local = own?.link.local() ?? false;
    const projects = deps.list.projectNotices().flatMap(({ key, name, managedTwice, managerLeftOut, unmanaged, managers, unreachedManagers, ownDeclares }) => {
      const settings = (fixes: boolean): LocalAction | null => (fixes && local ? { kind: 'project-settings', label: 'Open project settings', project: key } : null);

      return [
        managedTwice ? { id: `project:${key}:managers`, text: `${name} has more than one managing environment set: ${listed(managers)}. Choose one managing environment on ${name}'s "General" page in Settings.`, machine: null, action: settings(ownDeclares) } : null,
        managerLeftOut.length === 0 ? null : { id: `project:${key}:left-out`, text: `${name}'s managing environment is not set on ${listed(managerLeftOut)}, so work on ${name}'s tickets can start only on the managing environment. Choose the managing environment on ${name}'s "General" page in Settings.`, machine: null, action: settings(ownDeclares) },
        unmanaged ? { id: `project:${key}:unmanaged`, text: `${name}'s managing environment${unreachedManagers.length > 1 ? 's' : ''}${unreachedManagers.length === 0 ? '' : `, ${listed(unreachedManagers)},`} ${unreachedManagers.length > 1 ? 'are' : 'is'} not reached; its sources can't be changed now.`, machine: null, action: { kind: 'environments', label: 'Open Your environments' } as const } : null,
      ].filter((one) => one !== null);
    });

    return [...loopback, ...environments, ...projects];
  };

  return {
    asked: { get: asked.get, subscribe: asked.subscribe },
    /** The page's notices, each with when this page first saw it. */
    notices: (): LocalNotice[] => {
      const shown = current();
      const ids = new Set(shown.map((one) => one.id));

      for (const id of [...since.keys()]) if (!ids.has(id)) since.delete(id);

      return shown.map((one) => {
        if (!since.has(one.id)) since.set(one.id, deps.now());

        return { ...one, at: since.get(one.id)! };
      });
    },
    /** What the list's line names, or null while the list leaves out no environment's work items. */
    line: (): HiddenLine | null => {
      const hidden = new Set(deps.list.hiddenEnvironments());
      const clients = others().filter((one) => hidden.has(one.environment.address));
      const unreached = deps.dialog.unreached.get();
      const failed = [...unreached.names.map((name) => ({ name, id: UNREACHED })), ...clients.filter((one) => !pending(one)).map((one) => ({ name: environmentName(one.environment), id: idOf(one.environment.address) }))];
      const waiting = clients.filter(pending).map((one) => {
        const relay = relayOf(one);

        return { name: environmentName(one.environment), pairing: relay !== undefined && 'asking' in relay };
      });

      return failed.length === 0 && waiting.length === 0 ? null : { failed, pending: waiting };
    },
    /** Opens the bell with the focus on the notice of this ID. */
    why: (focus: string): void => asked.set({ asked: asked.get().asked + 1, focus }),
    /** A page notice's button. */
    act: (action: LocalAction): void => {
      if (action.kind === 'environments') deps.dialog.open();
      else if (action.kind === 'tailnet') void deps.dialog.openTailnet();
      else deps.settings.open(`project:${action.project}`);
    },
  };
}

export type PageNotices = ReturnType<typeof pageNotices>;

/** The list's line under its header: whose work items are not shown, with Why?, which opens the bell on the first of them, then who is still connecting. */
export function HiddenWork({ notices, unreached }: { notices: Pick<PageNotices, 'line' | 'why'>; unreached: Pick<EnvironmentsDialog['unreached'], 'get' | 'subscribe'> }): VNode | null {
  // Its own environment's last hello says which the `127.0.0.1` page does not reach.
  useSlice(unreached);

  const line = notices.line();

  if (line === null) {
    return null;
  }

  const connecting = line.pending.filter((one) => !one.pairing).map((one) => one.name);
  const pairing = line.pending.filter((one) => one.pairing).map((one) => one.name);
  const waiting = [connecting.length === 0 ? '' : `Connecting to ${listed(connecting)}…`, pairing.length === 0 ? '' : `Pairing with ${listed(pairing)}…`].filter((one) => one !== '').join(' ');

  return (
    <p class="hidden-work" role="status">
      {line.failed.length === 0 ? null : (
        <>
          Work items from {listed(line.failed.map((one) => one.name))} are not shown.{' '}
          <button type="button" class="link" data-action="hidden-work-why" onClick={() => notices.why(line.failed[0]!.id)}>
            Why?
          </button>
          {waiting === '' ? null : ' '}
        </>
      )}
      {waiting === '' ? null : waiting}
    </p>
  );
}
