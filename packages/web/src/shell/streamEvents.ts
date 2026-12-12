// The page's stream: each event it sends, applied to the page's slices in the order the page needs, then
// announced as the `event` moment, once every slice it changes is written and a `hello`'s work item has its kept tabs and its route's tab back.
import type { WebSettingsSlice } from '../settings/webSettings.js';
import { decodePageEvent, PAGE_EVENTS, TICK } from '@volant/shared/routes/pageEvents';
import type { ComposerFeature } from '../conversation/composerFeature.js';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import type { Environment } from '../connection/environment.js';
import type { Documents } from '../documents/documents.js';
import type { Interactions } from '../conversation/interactions.js';
import type { ListSlice } from '../list/listSlice.js';
import { needsText, notifyNeeds, playChime } from '../list/alerts.js';
import type { RowControlSlice } from '../list/rowControl.js';
import type { SeenMarks } from '../conversation/seenMarks.js';
import type { SessionSlice } from '../conversation/sessionSlice.js';
import type { Settings } from '../settings/settings.js';
import type { TabChoice } from '../tabs/tabChoice.js';
import type { TabCommands } from '../tabs/tabCommands.js';
import type { OpenedSlice } from '../tabs/tabs.js';
import type { Announced, StreamEvent } from './moments.js';
import type { RoutingSlice } from './route.js';
import type { SelectAnswers } from './selectAnswers.js';
import type { SelectCommands } from './selectCommands.js';
import type { SelectionSlice } from './selection.js';
import type { Toast } from './toast.js';
import { soon } from './soon.js';
import { itemRowKey } from '../list/listState.js';
import { itemPlace } from './route.js';

/** The events of the page's stream the page reads; the connection hears `tick` itself. */
export const EVENTS = PAGE_EVENTS.map((event) => event.name).filter((name) => name !== TICK.name);

/** One environment's connection, as the events of its stream change it. */
export interface StreamEnvironment {
  readonly environment: Environment;
  readonly link: Pick<ConnectionSlice, 'hello' | 'key' | 'state' | 'id'>;
}

/** The owners each event is applied to, in this order, and the commands it calls. */
export interface StreamOwners {
  /** The environments the page reaches, by address. */
  readonly environments: { of(address: string): StreamEnvironment | null };
  /** The address of the shown environment, whose stream alone changes the work item shown; null for the page's own. */
  shown(): string | null;
  readonly list: Pick<ListSlice, 'apply' | 'projectOf' | 'projects' | 'openProject' | 'project'>;
  readonly webSettings: Pick<WebSettingsSlice, 'apply'>;
  readonly session: Pick<SessionSlice, 'apply' | 'scope' | 'state'>;
  readonly tabs: Pick<TabCommands, 'apply'>;
  readonly documents: Pick<Documents, 'apply'>;
  readonly selection: Pick<SelectionSlice, 'wanted' | 'scoped' | 'hello' | 'rebind' | 'ask'>;
  readonly rowControl: Pick<RowControlSlice, 'take' | 'waitsFor'>;
  readonly seen: Pick<SeenMarks, 'unreadAgain' | 'report'>;
  /** The page's own environment named its ID: what the device kept by bare IDs becomes that environment's (keptKeys.ts). */
  ownId(id: string): void;
  readonly settings: Pick<Settings, 'reload' | 'paired'>;
  readonly toast: Pick<Toast, 'show'>;
  readonly selecting: Pick<SelectCommands, 'select'>;
  readonly answers: Pick<SelectAnswers, 'gone'>;
  readonly interactions: Pick<Interactions, 'notSent'>;
  readonly composer: Pick<ComposerFeature, 'notSent'>;
  readonly opened: Pick<OpenedSlice, 'open'>;
  readonly routing: Pick<RoutingSlice, 'waiting' | 'waitingEnvironment' | 'take'>;
  readonly choice: Pick<TabChoice, 'giveWay'>;
  /** Shows the tab the route waiting names for the work item shown (workItemTabs.ts). */
  routeTab(): void;
}

/**
 * Gives the handler of each event of the page's stream, which the connection opens and opens again (connection.ts): false for an event in
 * another form, which is dropped. Each applied event is announced as `event`.
 */
export function streamEvents(owners: StreamOwners, event: Pick<Announced<StreamEvent>, 'announce'>): (environment: Environment, type: string, raw: string) => boolean {
  const { list, webSettings, session, tabs, documents, selection, rowControl, seen, settings, toast, selecting, interactions, composer, opened, routing, choice } = owners;
  /** The work item the page asks to show; null before any choice. */
  const wanted = (): number | null => selection.wanted();
  /** A new stream since the work item was last shown on one, whose Changes tab reads again once it shows it. */
  let rebound = false;
  /** The address the page keeps an environment by in what it shows: null for the page's own. */
  const addressOf = (environment: Environment): string | null => (environment.own ? null : environment.address);
  /** A row key or place's environment ID for the shown environment: null for the page's own. */
  const routeIdOf = (environment: Environment, id: string | null): string | null => (environment.own ? null : (id ?? environment.id));

  /** Says the work items that became the operator's turn, from any environment: the project names them when the page reaches more than one. */
  const announceNeeds = (environment: Environment, items: ReadonlyArray<{ workItemId: number; message: string }>, sound: boolean): void => {
    const project = list.projectOf(environment.address);
    const named = (text: string): string => (project === null || list.projects().length < 2 ? text : `${project.name}: ${text}`);
    const open = (workItemId: number): void => {
      // A work item of a project not shown opens with its project.
      if (project !== null && list.project() !== project.key) list.openProject(project.key);
      void selecting.select(workItemId, null, false, addressOf(environment));
    };
    const last = items.at(-1);
    const link = owners.environments.of(environment.address)?.link;
    const tag = environment.own ? '' : `${link?.id() ?? environment.id ?? ''}/`;

    if (last !== undefined) {
      toast.show(named(needsText(last.message)), 'info', () => open(last.workItemId));
    }

    notifyNeeds(
      items.map((item) => ({ ...item, message: named(item.message) })),
      open,
      (workItemId) => `${tag}${workItemId}`,
    );

    if (sound) {
      playChime();
    }
  };

  return (environment, type, raw) => {
  const decoded = decodePageEvent(type, raw);

    // The connection listens only to the declared events; one that does not parse is a protocol failure, reported and dropped.
    if (decoded === null) {
      return true;
    }

    if ('error' in decoded) {
      console.warn(`Volant Code: the server sent an event in another form: ${decoded.error}`);
      return false;
    }

    const data = decoded.value;
    const own = owners.environments.of(environment.address);

    // An environment the page no longer reaches says nothing.
    if (own === null) {
      return true;
    }

    const link = own.link;
    const keyBefore = link.key();

    if (data.type === 'hello') link.hello(data.key, data.environment);
    if (data.type === 'hello' && environment.own && data.environment !== undefined) owners.ownId(data.environment);
    list.apply(environment, data);

    // The page's look and its Settings are its own environment's.
    if (environment.own) {
      webSettings.apply(data);

      // settings.json changed on disk: Settings reads it again, keeping unsaved edits under the changed-on-disk warning.
      if (type === 'settings-reloaded') {
        void settings.reload();
      }

      // A device paired: Devices closes its pairing dialog and shows the device.
      if (data.type === 'device-paired') {
        settings.paired(data.id);
      }
    }

    // The server chose this page to raise needs-you alerts (alerts.surface): the last message in the toast, a notification per work item, and
    // the chime when nothing else sounds; from every environment.
    if (data.type === 'needs') {
      announceNeeds(environment, data.items, data.sound === true);
    }

    // A one-time notice, such as a holder restart that went well: a toast, kept nowhere.
    if (data.type === 'notice') {
      toast.show(data.notice.text, 'info');
    }

    // Another environment's stream changes nothing of the work item shown: its `hello` brings its page key and the page's focus, and a message
    // it did not send goes back to its work item's draft there.
    if (addressOf(environment) !== owners.shown()) {
      if (data.type === 'hello' && link.key() !== keyBefore) {
        // Commands go once its connection is live, after this `hello`.
        soon(() => seen.report(true, environment.address));
      }

      const id = link.id();

      // A message this page sent there, or one the server gives back, goes back below that work item's draft, as for the one shown.
      if (data.type === 'message' && data.message.delivery === 'not-sent' && data.message.workItemId !== null && id !== null && !interactions.notSent(data.message.id, data.message.error ?? 'Your message was not sent. Try again.')) {
        composer.notSent(data.message, data.message.error ?? 'Your message was not sent. Try again.', data.giveBack === true, `${id}/${data.message.workItemId}`);
      }

      return true;
    }

    // A new stream's hello, before the page has selected its work item again on it, keeps what the page shows, so a reconnect within the grace
    // period changes nothing the operator sees.
    const keep = data.type === 'hello' && typeof data.key === 'string' && data.key !== keyBefore?.value && data.scope == null && wanted() !== null && session.scope()?.workItemId === wanted();
    const scopeBefore = session.scope();
    const stateBefore = session.state();

    if (!keep) session.apply(data);
    if (!keep) tabs.apply(data, scopeBefore);
    documents.apply(data, keep);
    const scope = session.scope();
    const pinnedState = session.state();
    // A state whose body changed is unread again under the same ID, so it is reported seen again once it shows.
    if (type === 'state' && pinnedState?.unread === true) seen.unreadAgain(pinnedState.id);
    // A pending choice ends with a scope that comes while no select is outstanding, its own or one the server showed itself; a late scope of an
    // earlier choice, a reconnect's hello with none, or any other event leaves it.
    if (scope != null && scope !== scopeBefore) selection.scoped();
    // The server shows nothing once the work item shown is deleted, here or on another device: the page leaves it, as Back to the list does.
    if (scopeBefore?.workItemId != null && scopeBefore.workItemId === wanted() && (scope?.workItemId ?? null) === null && link.key() === keyBefore) owners.answers.gone(scopeBefore.workItemId);
    if (link.key() !== keyBefore) rowControl.take();
    const routeId = routeIdOf(environment, link.id());
    const waitingRow = wanted() === null ? null : itemRowKey(wanted()!, routeId);
    if (scope?.workItemId === wanted() && waitingRow !== null && rowControl.waitsFor(waitingRow)) {
      const run = rowControl.take()!;
      soon(() => {
        if (session.scope()?.workItemId === wanted() && addressOf(environment) === owners.shown() && waitingRow === itemRowKey(wanted()!, routeId)) run();
      });
    }

    // A tab kept through a reconnect reads anew once the new stream shows the work item, as a new stream reads anew.
    const reconnected = type === 'hello' && rebound && wanted() !== null && scope?.workItemId === wanted() && !keep;

    if (reconnected) {
      rebound = false;
    }

    // A work item opened from an address or an alert shows with its project.
    if (type === 'hello' && scope?.workItemId != null) {
      const project = list.projectOf(environment.address);

      if (project !== null && list.project() !== project.key) list.openProject(project.key);
    }

    // The work item being opened has come: its conversation replaces the placeholder.
    if (type === 'hello') {
      selection.hello(scope?.workItemId ?? null);
    }

    if (type === 'hello') {
      // A new stream has a new key, unbound: the page selects its work item again.
      const fresh = link.key() !== keyBefore;

      if (fresh) {
        rebound = true;
        selection.rebind();
      }

      const resume = (): void => {
        if (fresh) {
          seen.report(true, environment.address);
        }

        selection.ask();
      };

      // A page refuses its commands until the connection is live, which it marks only once the page has read its hello, so after an outage
      // past the grace period, and on another environment's first connection, these go once the hello's handling ends.
      if (link.state() === 'offline' || (!environment.own && link.state() === 'connecting')) {
        soon(resume);
      } else {
        resume();
      }
    }

    // A message this page sent that was not sent: a card's answer goes back to its card, any other text to its own work item's draft.
    if (data.type === 'message' && data.message.delivery === 'not-sent') {
      const message = data.message;
      const error = message.error ?? 'Your message was not sent. Try again.';

      // A card's answer: its card shows why.
      if (!interactions.notSent(message.id, error)) {
        composer.notSent(message, error, data.giveBack === true);
      }
    }

    const shownItem = scope?.workItemId ?? null;

    // The server sends `scope` before the `hello` that carries the work item's tabs and artifacts, so a work item opens on its `hello`, which
    // puts out its opening tabs (`openTabs`) when it differs from the one opened last.
    if (type === 'hello') {
      opened.open(shownItem, shownItem === null ? null : itemPlace(routeId, shownItem));
    }

    // The route's tab, once its work item has come with its kept tabs (`applyRoute`); another work item that came first drops it.
    if (type === 'hello' && routing.waiting() !== null && shownItem !== null) {
      if (shownItem === routing.waiting() && routing.waitingEnvironment() === routeId) {
        owners.routeTab();
      } else {
        routing.take();
      }
    }

    // A kind that showed and shows nothing once the features took a `tabs` event or a `hello`, as the artifact shown closed on another device,
    // gives way in the choice too: History while open, else Changes, in the column, and the conversation in the conversation's pane. It keeps
    // no choice, so a later choice in the other layout does not bring it back.
    if (type === 'tabs' || type === 'hello') {
      choice.giveWay(() => event.announce({ type, before: stateBefore, data, reconnected }));
    } else {
      event.announce({ type, before: stateBefore, data, reconnected });
    }

    return true;
  };
}
