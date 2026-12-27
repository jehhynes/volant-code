// The page's stream: each event it sends, applied to the page's slices in the order the page needs, then
// announced as the `event` moment, once every slice it changes is written and a `hello`'s work item has its kept tabs and its route's tab back.
import { buildText } from '../connection/buildText.js';
import type { WebSettingsSlice } from '../settings/webSettings.js';
import { decodePageEvent, PAGE_EVENTS, TICK } from '@volant/shared/routes/pageEvents';
import type { NeedsItem, PairedEnvironment } from '@volant/shared/routes/pageEvents';
import type { ComposerFeature } from '../conversation/composerFeature.js';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import type { Environment } from '../connection/environment.js';
import type { Documents } from '../documents/documents.js';
import type { Interactions } from '../conversation/interactions.js';
import type { ListSlice } from '../list/listSlice.js';
import type { PluginPages } from '../plugins/pluginPages.js';
import { deviceAlerts, needsText, notifyNeeds, notifying, playChime } from '../list/alerts.js';
import { device } from './deviceStorage.js';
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
import type { SetupDialog } from '../setup/setupDialog.js';
import { soon } from './soon.js';
import { WORK_ITEM_ICON } from './workItemIcon.js';
import { itemRowKey } from '../list/listState.js';
import { itemPlace, workHash } from './route.js';

/** The events of the page's stream the page reads; the connection hears `tick` itself. */
export const EVENTS = PAGE_EVENTS.map((event) => event.name).filter((name) => name !== TICK.name);

/** One environment's connection, as the events of its stream change it. */
export interface StreamEnvironment {
  readonly environment: Environment;
  readonly link: Pick<ConnectionSlice, 'hello' | 'pluginsChanged' | 'key' | 'state' | 'id'>;
}

/** The owners each event is applied to, in this order, and the commands it calls. */
export interface StreamOwners {
  /** The environments the page reaches, by address. */
  readonly environments: { of(address: string): StreamEnvironment | null };
  /** The address of the shown environment, whose stream alone changes the work item shown; null for the page's own. */
  shown(): string | null;
  readonly list: Pick<ListSlice, 'apply' | 'projectOf' | 'checked'>;
  /** The plugins' page modules, which take each `hello` and plugin event, and start from the page's own environment's `plugins`. */
  readonly plugins: Pick<PluginPages, 'sync' | 'event' | 'hello'>;
  readonly webSettings: Pick<WebSettingsSlice, 'apply'>;
  readonly session: Pick<SessionSlice, 'apply' | 'scope' | 'state'>;
  readonly tabs: Pick<TabCommands, 'apply'>;
  readonly documents: Pick<Documents, 'apply'>;
  readonly selection: Pick<SelectionSlice, 'wanted' | 'hello' | 'rebind' | 'ask'>;
  readonly rowControl: Pick<RowControlSlice, 'take' | 'drop' | 'waitsFor'>;
  readonly seen: Pick<SeenMarks, 'check'>;
  readonly settings: Pick<Settings, 'reload' | 'paired' | 'environmentPaired'>;
  readonly toast: Pick<Toast, 'show'>;
  /** Connect your process, which the page's own server offers on a new install. */
  readonly setup: Pick<SetupDialog, 'offer'>;
  readonly selecting: Pick<SelectCommands, 'select'>;
  readonly answers: Pick<SelectAnswers, 'gone'>;
  readonly interactions: Pick<Interactions, 'notSent'>;
  readonly composer: Pick<ComposerFeature, 'notSent'>;
  readonly opened: Pick<OpenedSlice, 'open'>;
  readonly routing: Pick<RoutingSlice, 'waiting' | 'waitingEnvironment' | 'take'>;
  readonly choice: Pick<TabChoice, 'giveWay'>;
  /** Shows the tab the route waiting names for the work item shown (workItemTabs.ts). */
  routeTab(): void;
  /** Whether the shown work item's conversation is on screen: the page visible, no view, dialog or picture over it or in its place, and its tab chosen with no maximized column over it. */
  conversationShown(): boolean;
  /** The environments the page's own environment lists as paired with it, and its page at its tailnet name, from its `hello` (environmentsDialog.tsx). */
  paired?(paired: readonly PairedEnvironment[], address: string | null): void;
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

  /**
   * Says the work items that became the operator's turn, from any environment; each server sends only those of the projects the page checked,
   * and one of an earlier build, which runs one project, is heard only while that project is checked. A work item whose current session's
   * conversation is on screen gets nothing, on any device: its card arriving there is the alert.
   */
  const announceNeeds = (environment: Environment, all: readonly NeedsItem[]): void => {
    const shows = list.projectOf(environment.address);
    const alerts = deviceAlerts(device);
    const notify = notifying(alerts);
    const scope = session.scope();
    const inView = addressOf(environment) === owners.shown() && scope !== null && scope.earlier !== true && owners.conversationShown() ? scope.workItemId : null;
    const items = all.filter((item) => item.workItemId !== inView);

    if ((shows !== null && !list.checked().includes(shows.key)) || (!alerts.inApp && !notify) || items.length === 0) {
      return;
    }

    const open = (workItemId: number): void => void selecting.select(workItemId, null, false, addressOf(environment));
    const last = items.at(-1);
    const link = owners.environments.of(environment.address)?.link;
    const tag = environment.own ? '' : `${link?.id() ?? environment.id ?? ''}/`;

    if (alerts.inApp && last !== undefined) {
      toast.show(needsText(last.message), 'default', { action: { label: 'Open', run: () => open(last.workItemId) }, icon: last.icon ?? WORK_ITEM_ICON, iconTone: last.tone ?? 'muted' });
    }

    if (notify) {
      notifyNeeds(items, open, (workItemId) => `${tag}${workItemId}`, (workItemId) => `${location.origin}${location.pathname}${workHash(workItemId, routeIdOf(environment, link?.id() ?? null))}`);
    }

    if (alerts.sound) {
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

    if (data.type === 'hello') link.hello(data.key, data.environment, data.icon, data.plugins, data.build === undefined ? undefined : buildText(data.build, data.buildAt));
    if (data.type === 'plugins') link.pluginsChanged(data.plugins);
    if (environment.own && (data.type === 'hello' || data.type === 'plugins')) owners.plugins.sync(data.plugins);
    if (data.type === 'hello') owners.plugins.hello(environment, { key: data.key ?? null, host: data.host ?? null });
    if (data.type === 'plugin') owners.plugins.event(environment, data.plugin, data.data);
    list.apply(environment, data);

    // The page's look and its Settings are its own environment's.
    if (environment.own) {
      webSettings.apply(data);

      // settings.json changed on disk: Settings reads it again, keeping unsaved edits under the changed-on-disk warning.
      if (type === 'settings-reloaded') {
        void settings.reload();
      }

      // The environments it holds a pairing with, which the page reaches too.
      if (data.type === 'hello') {
        owners.paired?.(data.paired ?? [], data.address ?? null);
        owners.setup.offer(data.setup === true);
      }

      if (data.type === 'setup') owners.setup.offer(data.offered);

      // A device paired: Devices closes its pairing dialog and shows the device.
      if (data.type === 'device-paired') {
        settings.paired(data.id);
      }

      // Another environment paired by this one's code: Devices closes Pair an environment…'s panel and shows the environment.
      if (data.type === 'environment-paired') {
        settings.environmentPaired();
      }
    }

    // Needs-you alerts from every environment, shown as this device's switches say: the last message in the toast, a silent notification per
    // work item, and the chime.
    if (data.type === 'needs') {
      announceNeeds(environment, data.items);
    }

    // A one-time notice, such as a holder restart that went well: a toast, kept nowhere.
    if (data.type === 'notice') {
      toast.show(data.notice.text, 'default', { icon: data.notice.icon ?? 'info' });
    }

    // Another environment's stream changes nothing of the work item shown: its `hello` brings its page key, and a message
    // it did not send goes back to its work item's draft there.
    if (addressOf(environment) !== owners.shown()) {
      const id = link.id();

      // A message this page sent there, or one the server gives back, goes back below that work item's draft, as for the one shown.
      if (data.type === 'message' && data.message.delivery === 'not-sent' && data.message.workItemId !== null && id !== null && !interactions.notSent(data.message.id, data.message.error ?? 'Your message was not sent. Try again.')) {
        composer.notSent(data.message, data.message.error ?? 'Your message was not sent. Try again.', data.giveBack === true, `${id}/${data.message.workItemId}`);
      }

      return true;
    }

    // A new stream's hello, and the scope and hello its key gets before the page has selected its work item again on it (as `page-projects`
    // sends), keep what the page shows, so a reconnect changes nothing the operator sees and does not read as the work item deleted.
    const newKey = data.type === 'hello' && typeof data.key === 'string' && data.key !== keyBefore?.value;
    const keep = (newKey || (rebound && (data.type === 'hello' || data.type === 'scope'))) && data.scope == null && wanted() !== null && session.scope()?.workItemId === wanted();
    const scopeBefore = session.scope();
    const stateBefore = session.state();

    if (!keep) session.apply(data);
    if (!keep) tabs.apply(data, scopeBefore);
    documents.apply(data, keep);
    const scope = session.scope();
    // The server shows nothing once the work item shown is deleted, here or on another device: the page leaves it, as Back to the list does.
    if (scopeBefore?.workItemId != null && scopeBefore.workItemId === wanted() && (scope?.workItemId ?? null) === null && link.key() === keyBefore) owners.answers.gone(scopeBefore.workItemId);
    if (link.key() !== keyBefore) rowControl.drop();
    const routeId = routeIdOf(environment, link.id());
    const waitingRow = wanted() === null ? null : itemRowKey(wanted()!, routeId);
    if (scope?.workItemId === wanted() && waitingRow !== null && rowControl.waitsFor(waitingRow)) {
      const waiting = rowControl.take()!;
      soon(() => {
        if (session.scope()?.workItemId === wanted() && addressOf(environment) === owners.shown() && waitingRow === itemRowKey(wanted()!, routeId)) waiting.run();
        else waiting.dropped();
      });
    }

    // A tab kept through a reconnect reads anew once the new stream shows the work item, as a new stream reads anew.
    const reconnected = type === 'hello' && rebound && wanted() !== null && scope?.workItemId === wanted() && !keep;

    if (reconnected) {
      rebound = false;
    }

    // The work item or session being opened has come: its conversation replaces the placeholder. A conversation kept has not.
    if (data.type === 'hello') {
      selection.hello(data.scope);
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
          seen.check();
        }

        selection.ask();
      };

      // After an outage past the grace period the connection is marked live only once the page has read its hello, and another environment's
      // first connection is too, so these go once the hello's handling ends.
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
