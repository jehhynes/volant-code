// The left vertical icon strip (always visible outside the phone's layout): the pinned work items' icons while the list is not beside the page,
// then one button per non-Done status group in sidebar order with count bubbles, and Worktrees / Task Manager / Settings pinned to the bottom.
import type { PageGroup, PageRow } from '@volant/shared/routes/listHeaderRoutes';
import type { VNode } from 'preact';
import { useRef } from 'preact/hooks';
import { SourceLogo } from './listHeader.js';
import { WorkTile } from './workIcon.js';
import { WorkItemIcon } from '../shell/workItemIcon.js';
import { rowKey } from './listState.js';
import type { RowIcons } from './list.js';

/** The status groups shown in the icon strip, in sidebar fallback order, with fallback titles and codicon glyphs. */
export const STRIP_GROUPS = [
  { key: 'review', title: 'Ready for review', glyph: '\u{ea70}' },
  { key: 'blocked', title: 'Blocked on you', glyph: '\u{eaa2}' },
  { key: 'progress', title: 'In progress', glyph: '\u{eba6}' },
  { key: 'unstarted', title: 'Not started', glyph: '\u{eb09}' },
  { key: 'snoozed', title: 'Snoozed', glyph: '\u{ec75}' },
] as const;

export type StripBadgeTone = 'error' | 'attention' | 'review' | 'neutral';

/** The badge tone for a non-empty strip group: error if Blocked on you has a failed row, attention for Blocked on you, review for Ready for review, neutral otherwise. */
export function stripBadgeTone(key: string, group: PageGroup | undefined): StripBadgeTone {
  if (key === 'blocked') {
    return group?.rows.some((row) => row.stripe === 'error') ? 'error' : 'attention';
  }

  if (key === 'review') {
    return 'review';
  }

  return 'neutral';
}

/** A pinned work item's row and the group it is in. */
export interface PinnedEntry {
  readonly row: PageRow;
  readonly group: PageGroup;
}

/** Whether a row is a pinned work item's, which the strip and the Pinned group show. */
export const isPinned = (row: PageRow): boolean => row.pinnedAt !== undefined && row.workItemId !== null;

/**
 * A status group's rows that it lists and counts, in the list and on the strip: all but its pinned work items', which only the Pinned group lists
 * and only their own icons count.
 */
export const unpinnedRows = (group: PageGroup): PageRow[] => group.rows.filter((row) => !isPinned(row));

/** The pinned work items in `groups`, in the order pinned. */
export function pinnedEntries(groups: readonly PageGroup[]): PinnedEntry[] {
  return groups
    .flatMap((group) => group.rows.filter(isPinned).map((row) => ({ row, group })))
    .sort((a, b) => a.row.pinnedAt! - b.row.pinnedAt! || a.row.workItemId! - b.row.workItemId!);
}

/** Whether a pinned work item needs the operator: it is in Blocked on you or has a question waiting in any group. */
export const pinnedNeedsYou = ({ row, group }: PinnedEntry): boolean => group.key === 'blocked' || (row.questions ?? 0) > 0;

/** A pinned work item's tooltip: its title, its group and, while any wait on the operator, that questions are waiting. */
export const pinnedLabel = ({ row, group }: PinnedEntry): string => `${row.title} · ${group.title}${(row.questions ?? 0) > 0 ? ' · Questions waiting' : ''}`;

/** A badge's classes (list.css). */
export const badgeClass = (tone: StripBadgeTone): string => `icon-strip-badge${tone === 'neutral' ? '' : ` ${tone}`}`;

/** How long a touch holds a pinned icon before it opens Customize, as a right click does. */
const HOLD_MS = 500;

/**
 * A pinned work item's button: its tile, its source's logo on the tile while it has no icon or letter, and the needs-you dot while it needs
 * the operator; a press opens it, a right click or a held touch opens Customize. `active` while it is open.
 */
function PinnedButton({ entry, active, icons, onOpen, onCustomize }: { entry: PinnedEntry; active: boolean; icons: RowIcons; onOpen(key: string): void; onCustomize(key: string): void }): VNode {
  const { row } = entry;
  const id = row.workItemId!;
  // The row's key names its environment too, so equal IDs of two environments open their own.
  const key = rowKey(row);
  const label = pinnedLabel(entry);
  const hold = useRef<{ timer: ReturnType<typeof setTimeout> | null; held: boolean }>({ timer: null, held: false });
  const release = (): void => {
    if (hold.current.timer !== null) clearTimeout(hold.current.timer);
    hold.current.timer = null;
  };

  return (
    <button
      type="button"
      class={`icon-strip-button icon-strip-pinned${active ? ' active' : ''}`}
      data-pinned={String(id)}
      aria-label={label}
      title={label}
      aria-current={active ? 'true' : undefined}
      onClick={() => {
        if (hold.current.held) {
          hold.current.held = false;
          return;
        }

        onOpen(key);
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        release();
        onCustomize(key);
      }}
      onPointerDown={(event) => {
        hold.current.held = false;

        if (event.pointerType === 'touch') {
          release();
          hold.current.timer = setTimeout(() => {
            hold.current = { timer: null, held: true };
            onCustomize(key);
          }, HOLD_MS);
        }
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onPointerLeave={release}
    >
      <WorkTile icon={row.tile?.icon ?? null} letter={row.tile?.letter ?? null} color={row.tile?.color ?? null} fallback={<SourceLogo enabled={true} icon={(typeof icons === 'function' ? icons(row) : icons)[row.sourceKind]} />} class="strip-tile" />
      {pinnedNeedsYou(entry) ? <span class="needs-you needs-you-dot" aria-hidden="true"></span> : null}
    </button>
  );
}

interface StripEntry {
  readonly key: string;
  readonly title: string;
  readonly glyph: string;
  readonly group: PageGroup | undefined;
}

/** Derives the rendered strip group order from `groups` (excluding `done`), appending any missing fallback entries in fallback order. */
function orderedStripEntries(groups: readonly PageGroup[]): StripEntry[] {
  const entries: StripEntry[] = [];
  const seen = new Set<string>();

  for (const group of groups) {
    if (group.key === 'done' || seen.has(group.key)) {
      continue;
    }

    const fallback = STRIP_GROUPS.find((one) => one.key === group.key);

    seen.add(group.key);
    entries.push({
      key: group.key,
      title: group.title || fallback?.title || group.key,
      glyph: group.glyph || fallback?.glyph || '',
      group,
    });
  }

  for (const fallback of STRIP_GROUPS) {
    if (!seen.has(fallback.key)) {
      seen.add(fallback.key);
      entries.push({ key: fallback.key, title: fallback.title, glyph: fallback.glyph, group: undefined });
    }
  }

  // Each known group keeps its sidebar place whether or not the list sent it, so a group that empties never moves; a group the strip does
  // not know follows them, in the list's order.
  const rank = (key: string) => {
    const at = STRIP_GROUPS.findIndex((one) => one.key === key);

    return at === -1 ? STRIP_GROUPS.length : at;
  };

  return entries.sort((a, b) => rank(a.key) - rank(b.key));
}

export interface StatusIconStripProps {
  groups: readonly PageGroup[];
  /** The source kinds' logos (`sourceIcons`), which a pinned work item without an icon shows. */
  icons?: RowIcons | undefined;
  /** The open work item, whose pinned icon is marked. */
  /** The key of the open work item's row (`rowKey`), whose pinned icon is active; null with none. */
  openWorkItem?: string | null | undefined;
  onOpenPinned?: ((key: string) => void) | undefined;
  onCustomize?: ((key: string) => void) | undefined;
  /** Whether the list shows beside the page (pinned and not under the maximized column), where its Pinned group lists the pinned work items. */
  listBeside?: boolean | undefined;
  /** A status group's button: shows the group in the list, scrolled to or in the drawer. */
  onOpen(key: string): void;
  taskManagerOpen?: boolean | undefined;
  onToggleTaskManager?: (() => void) | undefined;
  /** Whether the worktree browser is open, and opening or closing it. */
  worktreesOpen?: boolean | undefined;
  onToggleWorktrees?: (() => void) | undefined;
  settingsOpen?: boolean | undefined;
  onToggleSettings?: (() => void) | undefined;
}

export function StatusIconStrip({ groups, icons = {}, openWorkItem = null, onOpenPinned, onCustomize, listBeside = false, onOpen, taskManagerOpen = false, onToggleTaskManager, worktreesOpen = false, onToggleWorktrees, settingsOpen = false, onToggleSettings }: StatusIconStripProps): VNode {
  const workItemsActive = !taskManagerOpen && !settingsOpen && !worktreesOpen;
  // The list's Pinned group shows the pinned work items, so the strip draws their icons only while the list is not beside the page.
  const pins = onOpenPinned === undefined || listBeside ? [] : pinnedEntries(groups);

  return (
    <>
      {/* The app's mark and name, not a control: no hover, no press, a rule below it. */}
      <div class="icon-strip-brand">
        {/* The flat mark in the strip's muted colour, so it does not compete with the pinned work items' tiles below it. */}
        <svg class="icon-strip-mark" viewBox="0 0 64 64" aria-hidden="true">
          <path d="M32 51 C27 34 17 21 3 13 C15 15 25 21 32 33 C39 21 49 15 61 13 C47 21 37 34 32 51 Z" />
        </svg>
        <span class="icon-strip-brand-name">
          Volant
          <br />
          Code
        </span>
      </div>
      {/* The pinned work items, in the order pinned, then a rule. */}
      {pins.length === 0 ? null : (
        <>
          {pins.map((entry) => (
            <PinnedButton key={rowKey(entry.row)} entry={entry} active={workItemsActive && rowKey(entry.row) === openWorkItem} icons={icons} onOpen={onOpenPinned!} onCustomize={(key) => onCustomize?.(key)} />
          ))}
          <div class="icon-strip-rule" aria-hidden="true"></div>
        </>
      )}
      {orderedStripEntries(groups).map((entry) => {
        const group = entry.group === undefined ? undefined : { ...entry.group, rows: unpinnedRows(entry.group) };
        const count = group?.rows.length ?? 0;
        const label = count === 0 ? entry.title : `${entry.title} (${count})`;
        const tone = stripBadgeTone(entry.key, group);

        return (
          <button
            type="button"
            key={entry.key}
            class={`icon-strip-button${count === 0 ? ' empty' : ''}`}
            data-group={entry.key}
            aria-label={label}
            title={label}
            onClick={() => onOpen(entry.key)}
          >
            <span class="codicon" aria-hidden="true">{entry.glyph}</span>
            {count === 0 ? null : (
              <span class={badgeClass(tone)} aria-hidden="true">
                {count}
              </span>
            )}
          </button>
        );
      })}
      {onToggleTaskManager === undefined && onToggleSettings === undefined ? null : (
        <div class="icon-strip-bottom">
          {onToggleWorktrees === undefined ? null : (
            <button
              type="button"
              class={`icon-strip-button icon-strip-worktrees${worktreesOpen ? ' active' : ''}`}
              data-action="icon-strip-worktrees"
              aria-label="Worktrees"
              title="Worktrees"
              aria-pressed={worktreesOpen}
              onClick={onToggleWorktrees}
            >
              <span class="codicon codicon-repo" aria-hidden="true"></span>
            </button>
          )}
          {onToggleTaskManager === undefined ? null : (
            <button
              type="button"
              class={`icon-strip-button icon-strip-task-manager${taskManagerOpen ? ' active' : ''}`}
              data-action="icon-strip-task-manager"
              aria-label="Task Manager"
              title="Task Manager"
              aria-pressed={taskManagerOpen}
              onClick={onToggleTaskManager}
            >
              <span class="codicon codicon-pulse" aria-hidden="true"></span>
            </button>
          )}
          {onToggleSettings === undefined ? null : (
            <button
              type="button"
              class={`icon-strip-button icon-strip-settings${settingsOpen ? ' active' : ''}`}
              data-action="icon-strip-settings"
              aria-label="Settings"
              title="Settings"
              aria-pressed={settingsOpen}
              onClick={onToggleSettings}
            >
              <span class="codicon codicon-settings-gear" aria-hidden="true"></span>
            </button>
          )}
        </div>
      )}
    </>
  );
}

export type PhoneNavTab = 'work' | 'worktrees' | 'task-manager' | 'settings';

export interface PhoneNavBarProps {
  active: PhoneNavTab;
  onWorkItems(): void;
  onWorktrees(): void;
  onTaskManager(): void;
  onSettings(): void;
}

/** The sticky bottom navigation bar in the phone layout: Work items, Worktrees, Task Manager, and Settings. */
export function PhoneNavBar({ active, onWorkItems, onWorktrees, onTaskManager, onSettings }: PhoneNavBarProps): VNode {
  return (
    <>
      <button
        type="button"
        class={`bottom-bar-button${active === 'work' ? ' active' : ''}`}
        data-action="bottom-bar-work"
        aria-label="Work items"
        title="Work items"
        aria-current={active === 'work' ? 'page' : undefined}
        onClick={onWorkItems}
      >
        <WorkItemIcon />
        <span class="bottom-bar-label">Work items</span>
      </button>
      <button
        type="button"
        class={`bottom-bar-button${active === 'worktrees' ? ' active' : ''}`}
        data-action="bottom-bar-worktrees"
        aria-label="Worktrees"
        title="Worktrees"
        aria-current={active === 'worktrees' ? 'page' : undefined}
        onClick={onWorktrees}
      >
        <span class="codicon codicon-repo" aria-hidden="true"></span>
        <span class="bottom-bar-label">Worktrees</span>
      </button>
      <button
        type="button"
        class={`bottom-bar-button${active === 'task-manager' ? ' active' : ''}`}
        data-action="bottom-bar-task-manager"
        aria-label="Task Manager"
        title="Task Manager"
        aria-current={active === 'task-manager' ? 'page' : undefined}
        onClick={onTaskManager}
      >
        <span class="codicon codicon-pulse" aria-hidden="true"></span>
        <span class="bottom-bar-label">Task Manager</span>
      </button>
      <button
        type="button"
        class={`bottom-bar-button${active === 'settings' ? ' active' : ''}`}
        data-action="bottom-bar-settings"
        aria-label="Settings"
        title="Settings"
        aria-current={active === 'settings' ? 'page' : undefined}
        onClick={onSettings}
      >
        <span class="codicon codicon-settings-gear" aria-hidden="true"></span>
        <span class="bottom-bar-label">Settings</span>
      </button>
    </>
  );
}
