// The list header's bell: the page's own notices (pageNotices.ts), then the notices of every environment of a checked project, each with its
// time, its machine while two or more run the project, its action and, where its server allows it, ×; then this device's alert switches.
import type { NoticeAction, PageNotice } from '@volant/shared/routes/listHeaderRoutes';
import { t, timeAgo, timeAt } from '../language/pageTexts.js';
import { useState } from 'preact/hooks';
import { MachineIcon } from '../connection/machineIcon.js';
import { device } from '../shell/deviceStorage.js';
import { fullTime } from '../shell/formatTime.js';
import { MenuButton } from '../shell/menu.js';
import { showWorking } from '../shell/working.js';
import type { BellNotice } from './listSlice.js';
import type { Machine } from '../connection/machineIcon.js';
import { allowNotifications, deviceAlerts, keepDeviceAlerts, notificationsRefused, notifying } from './alerts.js';
import type { DeviceAlerts } from './alerts.js';

/** The notice actions only this computer's page runs; a paired device's page leaves their buttons out. */
const LOCAL_ACTIONS: ReadonlySet<NoticeAction['kind']> = new Set(['settings', 'holder-restart', 'update']);

/** A notice's action as this page offers it, or null where it offers none. */
export function noticeAction(notice: PageNotice, local: boolean): NoticeAction | null {
  return notice.action === undefined || (!local && LOCAL_ACTIONS.has(notice.action.kind)) ? null : notice.action;
}

/** When a notice first showed, as the bell lists it: how long ago (`timeAgo`) within a day, else when (`timeAt`). */
export function noticeTime(at: number, now: number): string {
  return now - at < 24 * 60 * 60_000 ? timeAgo(Math.min(at, now), now) : timeAt(at, now);
}

/** A page notice's button: the Your environments dialog, this computer's page at its tailnet name, or a project's page in Settings. */
export type LocalAction = { kind: 'environments'; label: string } | { kind: 'tailnet'; label: string } | { kind: 'project-settings'; label: string; project: string };

/**
 * A notice the page works out itself, about what it reaches: something for the operator to fix, so it always counts; it has no ×, since it
 * clears once its cause does, and a button only where the page can take the operator to the fix.
 */
export interface LocalNotice {
  readonly id: string;
  readonly text: string;
  /** When this page first saw it. */
  readonly at: number;
  readonly machine: Machine | null;
  readonly action: LocalAction | null;
}

export interface NoticeBellProps {
  notices: readonly BellNotice[];
  /** The page's own notices, listed first. */
  local?: readonly LocalNotice[] | undefined;
  /** A page notice's button. */
  actLocal?: ((action: LocalAction) => void) | undefined;
  /** Opens the bell each time it changes from a press outside it, as the list's Why?, with the focus on the notice of this ID. */
  opened?: { readonly asked: number; readonly focus: string | null } | undefined;
  now: number;
  /** A notice's action, which this page offers, for the environment that sent it; the notices close first. */
  act(action: NoticeAction, address: string): void;
  /** × on a notice, or Dismiss all with null, which closes the notices. */
  dismiss(notice: BellNotice | null): Promise<unknown>;
}

/** This device's alert switches, as the bell's panel ends: each takes effect at once; turning Notifications on asks the browser first. */
function DeviceAlertSwitches() {
  const [alerts, setAlerts] = useState<DeviceAlerts>(() => deviceAlerts(device));
  const [refused, setRefused] = useState<string | null>(null);
  const set = (next: DeviceAlerts): void => {
    keepDeviceAlerts(device, next);
    setAlerts(next);
  };
  const notify = async (on: boolean): Promise<void> => {
    const why = on ? await allowNotifications() : null;

    setRefused(why);
    set({ ...deviceAlerts(device), notify: on && why === null });
  };
  // Notifications the browser stopped allowing since they were turned on show off, with why when it blocks them.
  const blocked = refused ?? (alerts.notify ? notificationsRefused() : null);
  const notifyOn = notifying(alerts);
  const row = (key: keyof DeviceAlerts, label: string, checked: boolean, change: (on: boolean) => void, help?: string | null) => (
    <label class="notice-switch" data-key={`alerts-${key}`}>
      <span class="notice-switch-text">
        {label}
        {help ? <span class="notice-switch-help">{help}</span> : null}
      </span>
      <span class="settings-switch">
        <input type="checkbox" role="switch" checked={checked} onChange={(event) => change((event.currentTarget as HTMLInputElement).checked)} />
        <span class="settings-switch-track" aria-hidden="true"></span>
      </span>
    </label>
  );

  return (
    <section class="notice-device" aria-label={t('list.bell.device.label')}>
      <h3 class="notice-device-title">{t('list.bell.device.label')}</h3>
      {row('inApp', t('list.bell.inApp.label'), alerts.inApp, (on) => set({ ...alerts, inApp: on }))}
      {row('sound', t('list.bell.sound.label'), alerts.sound, (on) => set({ ...alerts, sound: on }))}
      {row('notify', t('list.bell.notifications.label'), notifyOn, (on) => void notify(on), blocked)}
    </section>
  );
}

/**
 * The bell, with the unread dot while an action notice is there and their count in its name; it opens the notices, then Dismiss all, and this
 * device's alert switches, as a menu (menu.tsx) that holds no menu rows.
 */
export function NoticeBell({ notices, local = [], actLocal = () => {}, opened, now, act, dismiss }: NoticeBellProps) {
  const count = local.length + notices.filter((one) => one.notice.class === 'action').length;
  const label = count === 0 ? t('common.notices.label') : t('list.bell.count.label', { count });

  return (
    <MenuButton anchor="menu-anchor notice-anchor" attrs={{ 'data-key': 'notices' }} {...(opened === undefined ? {} : { openOn: opened.asked, focusOnOpen: opened.focus === null ? '.notice' : `.notice[data-id="${opened.focus}"]`, openers: '[data-action="hidden-work-why"]' })} look="icon" class="notice-bell" action="list-notices" popup="dialog" title={label} name={label} icon="bell" after={count === 0 ? null : <span class="unread-dot" aria-hidden="true"></span>}>
      {(close) => (
        <div class="glass menu notice-panel" role="dialog" aria-label={t('common.notices.label')}>
          <div class="notice-head">
            <span class="codicon codicon-bell" aria-hidden="true"></span>
            <h2 class="notice-title">{t('common.notices.label')}</h2>
            {notices.some((one) => one.notice.dismissible) ? (
              <button type="button" class="notice-link" data-action="list-notice-dismiss-all"
                onClick={() => {
                  close();
                  void dismiss(null);
                }}
              >
                {t('list.bell.dismissAll.label')}
              </button>
            ) : null}
          </div>
          {notices.length + local.length === 0 ? <p class="notice-empty">{t('list.bell.none.empty')}</p> : null}
          <ul class="notice-list">
            {local.map((notice) => (
              <li key={`page:${notice.id}`} class="notice action" data-id={notice.id} tabIndex={-1}>
                <span class="codicon codicon-warning notice-icon" aria-hidden="true"></span>
                <div class="notice-body">
                  <p class="notice-text">{notice.text}</p>
                  <p class="notice-meta">
                    {notice.machine === null ? null : (
                      <span class="notice-machine">
                        <MachineIcon icon={notice.machine.icon} />
                        {notice.machine.name}
                      </span>
                    )}
                    <time dateTime={new Date(notice.at).toISOString()} data-tip={fullTime(notice.at)}>
                      {noticeTime(notice.at, now)}
                    </time>
                    {notice.action === null ? null : (
                      <button type="button" class="notice-link" data-action="list-notice-action" data-id={notice.id} data-kind={notice.action.kind}
                        onClick={() => {
                          close();
                          actLocal(notice.action!);
                        }}
                      >
                        {notice.action.label}
                      </button>
                    )}
                  </p>
                </div>
              </li>
            ))}
            {notices.map((entry) => {
              const { notice } = entry;
              const action = noticeAction(notice, entry.local);

              return (
                <li key={`${entry.address} ${notice.id}`} class={`notice ${notice.class}`} data-id={notice.id}>
                  <span class={`codicon codicon-${notice.class === 'transient' ? 'sync' : 'warning'} notice-icon`} aria-hidden="true"></span>
                  <div class="notice-body">
                    <p class="notice-text" data-tip={notice.title}>{notice.text}</p>
                    <p class="notice-meta">
                      {entry.machine === null ? null : (
                        <span class="notice-machine">
                          <MachineIcon icon={entry.machine.icon} />
                          {entry.machine.name}
                        </span>
                      )}
                      <time dateTime={new Date(notice.at).toISOString()} data-tip={fullTime(notice.at)}>
                        {noticeTime(notice.at, now)}
                      </time>
                      {action === null ? null : (
                        <button type="button" class="notice-link" data-action="list-notice-action" data-id={notice.id} data-kind={action.kind}
                          onClick={() => {
                            close();
                            act(action, entry.address);
                          }}
                        >
                          {action.label}
                        </button>
                      )}
                    </p>
                  </div>
                  {notice.dismissible ? (
                    <button type="button" class="icon dismiss" data-action="list-notice-dismiss" data-id={notice.id} data-tip={t('common.dismiss.label')} aria-label={t('common.dismiss.label')} onClick={(event) => showWorking(event.currentTarget, () => dismiss(entry))}>
                      <span class="codicon codicon-close" aria-hidden="true"></span>
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <DeviceAlertSwitches />
        </div>
      )}
    </MenuButton>
  );
}
