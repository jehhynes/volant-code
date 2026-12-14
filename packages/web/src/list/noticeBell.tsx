// The list header's bell: the notices of every environment of a checked project, each with its time, its machine while two or more run the
// project, its action and, where its server allows it, ×.
import type { NoticeAction, PageNotice } from '@volant/shared/routes/listHeaderRoutes';
import { timeAgo, timeAt } from '@volant/shared/time';
import { MachineIcon } from '../connection/machineIcon.js';
import { fullTime } from '../shell/formatTime.js';
import { Menu } from '../shell/menu.js';
import type { BellNotice } from './listSlice.js';

/** The notice actions only this computer's page runs; a paired device's page leaves their buttons out. */
const LOCAL_ACTIONS: ReadonlySet<NoticeAction['kind']> = new Set(['settings', 'holder-restart']);

/** A notice's action as this page offers it, or null where it offers none. */
export function noticeAction(notice: PageNotice, local: boolean): NoticeAction | null {
  return notice.action === undefined || (!local && LOCAL_ACTIONS.has(notice.action.kind)) ? null : notice.action;
}

/** When a notice first showed, as the bell lists it: how long ago (`timeAgo`) within a day, else when (`timeAt`). */
export function noticeTime(at: number, now: number): string {
  return now - at < 24 * 60 * 60_000 ? timeAgo(Math.min(at, now), now) : timeAt(at, now);
}

export interface NoticeBellProps {
  notices: readonly BellNotice[];
  now: number;
  /** A notice's action, which this page offers, for the environment that sent it; the notices close first. */
  act(action: NoticeAction, address: string): void;
  /** × on a notice, or Dismiss all with null, which closes the notices. */
  dismiss(notice: BellNotice | null): void;
}

/**
 * The bell, with the unread dot while an action notice is there and their count in its name; it opens the notices, then Dismiss all, as a menu (menu.tsx) that holds no menu rows. Nothing while
 * no action notice is there.
 */
export function NoticeBell({ notices, now, act, dismiss }: NoticeBellProps) {
  const count = notices.filter((one) => one.notice.class === 'action').length;

  if (count === 0) {
    return null;
  }

  const label = `Notices: ${count}`;

  return (
    <Menu
      class="menu-anchor notice-anchor"
      attrs={{ 'data-key': 'notices' }}
      button={(open, toggle) => (
        <button type="button" class="icon notice-bell" data-action="list-notices" aria-haspopup="dialog" aria-expanded={open} title={label} aria-label={label} onClick={toggle}>
          <span class="codicon codicon-bell" aria-hidden="true"></span>
          <span class="unread-dot" aria-hidden="true"></span>
        </button>
      )}
    >
      {(close) => (
        <div class="glass menu notice-panel" role="dialog" aria-label="Notices">
          <div class="notice-head">
            <span class="codicon codicon-bell" aria-hidden="true"></span>
            <h2 class="notice-title">Notices</h2>
            {notices.some((one) => one.notice.dismissible) ? (
              <button type="button" class="notice-link" data-action="list-notice-dismiss-all"
                onClick={() => {
                  close();
                  dismiss(null);
                }}
              >
                Dismiss all
              </button>
            ) : null}
          </div>
          <ul class="notice-list">
            {notices.map((entry) => {
              const { notice } = entry;
              const action = noticeAction(notice, entry.local);

              return (
                <li key={`${entry.address} ${notice.id}`} class={`notice ${notice.class}`} data-id={notice.id}>
                  <span class={`codicon codicon-${notice.class === 'transient' ? 'sync' : 'warning'} notice-icon`} aria-hidden="true"></span>
                  <div class="notice-body">
                    <p class="notice-text" title={notice.title}>{notice.text}</p>
                    <p class="notice-meta">
                      {entry.machine === null ? null : (
                        <span class="notice-machine">
                          <MachineIcon icon={entry.machine.icon} />
                          {entry.machine.name}
                        </span>
                      )}
                      <time dateTime={new Date(notice.at).toISOString()} title={fullTime(notice.at)}>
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
                    <button type="button" class="icon dismiss" data-action="list-notice-dismiss" data-id={notice.id} title="Dismiss" aria-label="Dismiss" onClick={() => dismiss(entry)}>
                      <span class="codicon codicon-close" aria-hidden="true"></span>
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </Menu>
  );
}
