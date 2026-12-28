import { createPortal } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { ModalFrame } from '../dialogs/modalFrame.js';
import { pageLocale, refusalText, t } from '../language/pageTexts.js';
import { copyText } from '../shell/clipboard.js';
import { filtersLook, MenuButton, MenuRow, PopupButton } from '../shell/menu.js';
import { useReadDelay, WORKING_MS } from '../shell/readDelay.js';
import { showToast } from '../shell/toast.js';

export const LOG_POLL_MS = 2_000;
/** Lines each poll reads; new lines beyond it in one poll leave a gap the view says. */
export const LOG_POLL_LINES = 500;
/** Lines each Load earlier lines adds, and the most the view keeps. */
const STEP = 500;
export const LOG_MAX_LINES = 20_000;
/** Lines compared to find where a read meets the lines held, so repeated text is not taken for the same place. */
const MATCH = 5;
/** `file` names the file read and `size` its length, so a rotated, replaced or cut file starts the view again. */
type Tail = { text: string; more: boolean; limited: boolean; missing: boolean; file?: string; size?: number };

/** The logs the view can show, each read through the same route, with its label's key. */
export const LOG_SOURCES = [{ value: 'server', label: 'log.sources.server.label' }, { value: 'holder', label: 'log.sources.holder.label' }] as const;
type Source = (typeof LOG_SOURCES)[number]['value'];

/** A read's lines without their line endings, and whether the last one has no newline yet. */
export function splitLines(text: string): { rows: string[]; partial: boolean } {
  if (text === '') return { rows: [], partial: false };
  const rows = text.split(/\r?\n/);
  const partial = rows.at(-1) !== '';
  if (!partial) rows.pop();
  return { rows, partial };
}

function sameRun(a: readonly string[], aEnd: number, b: readonly string[], bEnd: number, count: number): boolean {
  for (let k = 0; k < count; k++) if (a[aEnd - k] !== b[bEnd - k]) return false;
  return true;
}

/** The held lines with the read's newer ones appended, or the read alone (`gap`) when it does not reach the held lines' end. */
export function mergeTail(held: readonly string[], read: readonly string[]): { rows: string[]; added: number; gap: boolean } {
  if (held.length === 0) return { rows: [...read], added: read.length, gap: false };
  // Near the read's start the run is as long as the read allows. Where repeated lines leave two places that match, which one is the held end
  // cannot be known, so the read starts the view again rather than drop lines.
  let found = -1;
  for (let i = read.length - 1; i >= 0; i--) {
    if (sameRun(read, i, held, held.length - 1, Math.min(MATCH, held.length, i + 1))) {
      if (found !== -1) {
        found = -1;
        break;
      }
      found = i;
    }
  }
  if (found !== -1) return { rows: [...held, ...read.slice(found + 1)], added: read.length - 1 - found, gap: false };
  return { rows: [...read], added: read.length, gap: true };
}

/** The lines a longer read holds before the held ones' first, or null when it does not reach them (the file was rotated or truncated). */
export function earlierLines(held: readonly string[], read: readonly string[]): string[] | null {
  if (held.length === 0) return [...read];
  const count = Math.min(MATCH, held.length);
  for (let j = 0; j + count <= read.length; j++) {
    if (sameRun(read, j + count - 1, held, count - 1, count)) return read.slice(0, j);
  }
  return null;
}

const STAMP = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\s/;

export type Level = 'error' | 'warn' | 'info' | 'debug';
/** The levels, each with its label's key. */
const LEVELS = [{ level: 'error', label: 'log.levels.error.label' }, { level: 'warn', label: 'log.levels.warn.label' }, { level: 'info', label: 'log.levels.info.label' }, { level: 'debug', label: 'log.levels.debug.label' }] as const;
const DEFAULT_LEVELS: readonly Level[] = ['error', 'warn', 'info'];
const LINE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z) (?:(error|warn|info|debug) +)?(.*)$/;

/** A log line: its time, level and area from `<ISO> <level> <area>: <text>`; a line before levels counts as info, and one with no timestamp, such as a stack frame, belongs to the line above. */
export type LogRow = { raw: string; at: Date | null; level: Level; area: string; text: string; continued: boolean };

export function parseRows(lines: readonly string[]): LogRow[] {
  const rows: LogRow[] = [];
  let last: LogRow | null = null;
  for (const raw of lines) {
    const found = LINE.exec(raw);
    if (found === null) {
      rows.push({ raw, at: last?.at ?? null, level: last?.level ?? 'info', area: last?.area ?? '', text: raw, continued: true });
      continue;
    }
    const text = found[3]!;
    last = { raw, at: new Date(found[1]!), level: (found[2] as Level | undefined) ?? 'info', area: (/^(work item|[a-z]+)\b/i.exec(text)?.[1] ?? '').toLowerCase(), text, continued: false };
    rows.push(last);
  }
  return rows;
}

/** The local time of the newest line with a timestamp, or null. */
function lastTime(rows: readonly string[]): string | null {
  for (let i = rows.length - 1; i >= 0; i--) {
    const stamp = STAMP.exec(rows[i]!)?.[1];
    if (stamp !== undefined) return new Date(stamp).toLocaleTimeString(pageLocale());
  }
  return null;
}

/** The view's lines: `drawn` is what shows; `latest` what the server last answered, which differs from `drawn` only while not following. */
type Model = {
  drawn: string[];
  latest: string[];
  /** The last line read has no newline yet, so the next read replaces it. */
  partial: boolean;
  /** Lines in `latest` not drawn yet; with `gap`, lines were skipped and `latest` replaces `drawn` on Jump to latest. */
  waiting: number;
  gap: boolean;
  /** The first line held is the file's first. */
  atStart: boolean;
  limited: boolean;
  missing: boolean;
  loaded: boolean;
  note: string | null;
  file: string;
  size: number;
  /** Why the server gives this log no lines yet. */
};

const EMPTY: Model = { drawn: [], latest: [], partial: false, waiting: 0, gap: false, atStart: false, limited: false, missing: false, loaded: false, note: null, file: '', size: 0 };

/**
 * The phone's layout (`phone`) puts the filters in a bottom sheet drawn into `sheet.host`, whose dialogs the page's layers take in on
 * `sheet.sync`; without a host the sheet draws in place.
 */
export interface LogViewerProps {
  fetch: typeof fetch;
  phone?: boolean | undefined;
  sheet?: { host: HTMLElement; sync(): void } | undefined;
}

export function LogViewer({ fetch: read, phone = false, sheet: sheetHost }: LogViewerProps) {
  const [, redraw] = useState(0);
  const model = useRef<Model>(EMPTY);
  const [filter, setFilter] = useState('');
  const [source, setSource] = useState<Source>('server');
  const [wrap, setWrap] = useState(false);
  const [paused, setPaused] = useState(false);
  const [scrolledUp, setScrolledUp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [clock, setClock] = useState(() => Date.now());
  const output = useRef<HTMLDivElement>(null);
  // Earlier lines are asked for, from the press until they come or their read fails: they may wait for a poll on its way first.
  const wantEarlier = useRef(false);
  const [earlierAsked, setEarlierAsked] = useState(false);
  const askEarlier = (on: boolean): void => {
    wantEarlier.current = on;
    setEarlierAsked(on);
  };
  const earlierWorking = useReadDelay(earlierAsked, null, WORKING_MS);
  const kick = useRef<() => void>(() => {});
  /** The output's height before earlier lines were drawn above, so the line in view stays put. */
  const anchor = useRef<number | null>(null);
  const following = !paused && !scrolledUp;
  const followingRef = useRef(following);
  followingRef.current = following;

  const [levels, setLevels] = useState<ReadonlySet<Level>>(() => new Set<Level>(DEFAULT_LEVELS));
  const [area, setArea] = useState('');
  const [sheetOpen, setSheetOpen] = useState(false);
  const sheetShown = phone && sheetOpen;

  // Outside the phone's layout the sheet closes, so it does not open again unasked on the way back.
  useEffect(() => {
    if (!phone) setSheetOpen(false);
  }, [phone]);
  const m = model.current;
  const parsed = useMemo(() => parseRows(m.drawn), [m.drawn]);
  const areas = useMemo(() => [...new Set(parsed.map((row) => row.area).filter((one) => one !== ''))].sort(), [parsed]);
  const errors = parsed.filter((row) => row.level === 'error' && !row.continued).length;
  const query = filter.toLocaleLowerCase();
  const selecting = query !== '' || levels.size < LEVELS.length || area !== '';
  const shownRows = selecting ? parsed.filter((row) => levels.has(row.level) && (area === '' || row.area === area) && (query === '' || row.raw.toLocaleLowerCase().includes(query))) : parsed;
  const shown = shownRows.map((row) => row.raw);

  const update = (next: Model): void => {
    model.current = next;
    redraw((n) => n + 1);
  };

  /** Draws the lines that wait, and follows again. */
  const toLatest = (): void => {
    const now = model.current;
    setPaused(false);
    setScrolledUp(false);
    update({ ...now, drawn: now.latest, waiting: 0, gap: false, note: now.gap ? t('log.skippedWhilePaused.note') : null });
  };

  const apply = (tail: Tail, earlier: boolean): void => {
    const now = model.current;
    const { rows, partial } = splitLines(tail.text);
    const base = { ...now, limited: tail.limited, missing: tail.missing, loaded: true, file: tail.file ?? '', size: tail.size ?? 0 };
    const replaced = now.loaded && !now.missing && !tail.missing && ((tail.file ?? '') !== now.file || (tail.size ?? 0) < now.size);
    if (tail.missing || (!now.loaded && !earlier) || replaced) {
      update({ ...base, drawn: rows, latest: rows, partial, waiting: 0, gap: false, atStart: !tail.more, note: replaced && !earlier ? t('log.replaced.note') : null });
      if (replaced && !earlier) {
        setPaused(false);
        setScrolledUp(false);
      }
      return;
    }
    if (earlier) {
      const before = earlierLines(now.drawn, rows);
      if (before === null) {
        update({ ...base, note: t('log.earlierGone.note') });
        return;
      }
      // The read starts at the file's first line only when nothing earlier is left.
      const atStart = !tail.more || tail.limited;
      const shared = now.latest[0] === now.drawn[0];
      anchor.current = output.current?.scrollHeight ?? null;
      update({ ...base, drawn: [...before, ...now.drawn], latest: shared ? [...before, ...now.latest] : now.latest, atStart, note: null });
      return;
    }
    const held = now.partial ? now.latest.slice(0, -1) : now.latest;
    const merged = mergeTail(held, rows);
    const added = merged.added - (now.partial && !merged.gap ? 1 : 0);
    let latest = merged.rows;
    let atStart = merged.gap ? !tail.more : now.atStart;
    if (latest.length > LOG_MAX_LINES) {
      latest = latest.slice(-LOG_MAX_LINES);
      atStart = false;
    }
    if (followingRef.current) {
      update({ ...base, drawn: latest, latest, partial, waiting: 0, gap: false, atStart, note: merged.gap && now.drawn.length > 0 ? t('log.skipped.note') : now.note });
    } else {
      update({ ...base, latest, partial, waiting: now.gap || merged.gap ? Math.max(now.waiting + Math.max(added, 0), 1) : now.waiting + Math.max(added, 0), gap: now.gap || merged.gap, atStart: merged.gap ? now.atStart : atStart });
    }
  };

  useEffect(() => {
    let closed = false;
    let pending: AbortController | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async (): Promise<void> => {
      if (closed || pending !== null || document.hidden) return;
      clearTimeout(timer);
      const earlier = wantEarlier.current;
      const lines = earlier ? Math.min(LOG_MAX_LINES, model.current.latest.length + STEP) : LOG_POLL_LINES;
      const controller = new AbortController();
      pending = controller;
      try {
        const response = await read(`/v1/page/server-log?lines=${lines}${source === 'server' ? '' : `&log=${source}`}`, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
        const body = await response.json();
        if (closed || pending !== controller) return;
        if (!response.ok) throw new Error(refusalText(body, t('log.unreadable.error')));
        if (earlier) askEarlier(false);
        apply(body as Tail, earlier);
        setError(null);
        setCheckedAt(Date.now());
      } catch (error) {
        if (!closed && pending === controller) {
          if (earlier) askEarlier(false);
          setError((error as Error).message);
        }
      } finally {
        if (!closed && pending === controller) {
          pending = null;
          if (!document.hidden) timer = setTimeout(() => void load(), wantEarlier.current ? 0 : LOG_POLL_MS);
        }
      }
    };
    const visibility = (): void => {
      clearTimeout(timer);
      if (document.hidden) {
        pending?.abort();
        pending = null;
      } else void load();
    };
    kick.current = () => void load();
    void load();
    document.addEventListener('visibilitychange', visibility);
    return () => {
      closed = true;
      clearTimeout(timer);
      pending?.abort();
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [read, source]);

  useLayoutEffect(() => {
    const node = output.current;
    if (node === null) return;
    if (anchor.current !== null) {
      node.scrollTop += node.scrollHeight - anchor.current;
      anchor.current = null;
    } else if (following) node.scrollTop = node.scrollHeight;
  }, [m.drawn, following, wrap, filter, levels, area]);

  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);

  const copy = async (): Promise<void> => {
    if (await copyText(shown.map((line) => `${line}\n`).join(''))) showToast(t('common.copied.status'), 'default', { icon: 'check' });
    else showToast(t('log.copyFailed.error'));
  };

  const canLoadEarlier = m.loaded && !m.missing && !m.atStart && !m.limited && m.latest.length < LOG_MAX_LINES;
  const time = lastTime(m.drawn);
  const seconds = checkedAt === null ? null : Math.max(0, Math.round((clock - checkedAt) / 1000));
  const liveStatus = seconds === null
    ? time === null ? t('log.live.status') : t('log.liveLastLine.status', { time })
    : time === null ? t('log.liveChecked.status', { seconds }) : t('log.liveLastLineChecked.status', { time, seconds });
  const live = error !== null
    ? <span class="server-log-failing">{t('log.notUpdating.status', { why: error.replace(/\.$/, '') })}</span>
    : following
      ? <span>{liveStatus}</span>
      : m.waiting > 0
        ? <span>{m.gap ? t('log.pausedSkipped.status') : t('log.pausedNewLines.status', { count: m.waiting })}</span>
        : <span>{t('log.paused.status')}</span>;
  const empty = !m.loaded ? t('common.loading.status') : m.missing ? t('log.noFile.empty') : m.drawn.length === 0 ? m.limited ? t('log.tailOnly.empty') : t('log.noLines.empty') : null;
  const matches = empty !== null ? empty : !selecting ? t('log.loaded.status', { count: m.drawn.length }) : shown.length === 0 ? t('log.noMatch.empty') : t('log.linesShown.status', { shown: shown.length, total: m.drawn.length });
  const further = selecting && canLoadEarlier ? ` · ${t('log.searchFurther.note')}` : '';
  // From the latest set, so clicks between renders all count.
  const toggle = (level: Level): void => setLevels((now) => {
    const next = new Set(now);
    if (next.has(level)) next.delete(level);
    else next.add(level);
    return next;
  });
  /** Shows another log, starting the view again. */
  const choose = (next: Source): void => {
    if (next === source) return;
    askEarlier(false);
    anchor.current = null;
    model.current = EMPTY;
    setPaused(false);
    setScrolledUp(false);
    setError(null);
    setCheckedAt(null);
    setArea('');
    setSource(next);
  };
  const sourceLabel = t(LOG_SOURCES.find((one) => one.value === source)!.label);
  const sourceOptions = LOG_SOURCES.map((one) => <option value={one.value}>{t(one.label)}</option>);
  const levelChips = LEVELS.map(({ level, label }) => <button type="button" class={`chip server-log-chip level-${level}`} aria-pressed={levels.has(level)} onClick={() => toggle(level)}>{t(label)}</button>);
  const areaOptions = [<option value="">{t('log.allAreas.label')}</option>, ...areas.map((one) => <option value={one}>{one}</option>)];
  // Pressed, it shows only the errors; pressed again, the default levels.
  const errorsOnly = levels.size === 1 && levels.has('error');
  const errorsButton = errors === 0 ? null : <button type="button" class="server-log-errors" aria-pressed={errorsOnly} data-tip={errorsOnly ? t('log.defaultLevels.tip') : t('log.errorsOnly.tip')} onClick={() => setLevels(new Set<Level>(errorsOnly ? DEFAULT_LEVELS : ['error']))}>{t('log.errorsInLoaded.label', { count: errors })}</button>;
  // The filters that differ from the default: the levels as one and the area, and in the phone's sheet the log too.
  const filtered = (levels.size === DEFAULT_LEVELS.length && DEFAULT_LEVELS.every((one) => levels.has(one)) ? 0 : 1) + (area === '' ? 0 : 1);
  const changed = (source === 'server' ? 0 : 1) + filtered;
  const reset = (): void => {
    choose('server');
    setLevels(new Set<Level>(DEFAULT_LEVELS));
    setArea('');
  };
  /** Filters' label and its name with the count of filters changed. */
  const filterNames = (count: number) => ({ label: t('common.filters.label'), name: count === 0 ? t('common.filters.label') : t('common.filtersChanged.label', { count }) });
  const sync = sheetHost?.sync;

  useLayoutEffect(() => sync?.(), [sheetShown, sync]);

  // The phone's status names the newest line's time and the count alone, on one line that ellipsizes.
  const phoneLive = error !== null
    ? <span class="server-log-failing">{t('log.notUpdating.status', { why: error.replace(/\.$/, '') })}</span>
    : following
      ? <span>{time === null ? t('log.live.status') : t('log.phone.liveLastLine.status', { time })}</span>
      : <span>{m.waiting === 0 ? t('log.phone.paused.status') : m.gap ? t('log.phone.pausedSkipped.status') : t('log.phone.pausedNewLines.status', { count: m.waiting })}</span>;
  const phoneMatches = empty !== null ? empty : !selecting ? t('log.loaded.status', { count: m.drawn.length }) : shown.length === 0 ? t('log.phone.noMatch.empty') : t('log.phone.linesShown.status', { shown: shown.length, total: m.drawn.length });
  const resume = m.waiting > 0 ? t('log.jumpToLatest.label') : t('log.resume.label');
  const pause = following
    ? <button type="button" class="icon server-log-pause" data-tip={t('log.pause.label')} aria-label={t('log.pause.label')} onClick={() => setPaused(true)}><span class="codicon codicon-debug-pause" aria-hidden="true"></span></button>
    : <button type="button" class="icon server-log-pause" data-tip={resume} aria-label={resume} onClick={toLatest}><span class="codicon codicon-play" aria-hidden="true"></span></button>;
  const filterBox = <input class="dialog-input" type="search" aria-label={t('log.filter.label')} placeholder={t('log.filter.placeholder')} value={filter} onInput={(event) => setFilter(event.currentTarget.value)} />;
  const phoneBar = <>
    <div class="server-log-bar">
      {filterBox}
      <PopupButton {...filtersLook('server-log-filters', changed, filterNames(changed))} popup="dialog" open={sheetShown} onClick={() => setSheetOpen(true)} />
      {pause}
    </div>
    <p class="server-log-note server-log-status" role="status">{phoneLive}{' · '}{phoneMatches}</p>
  </>;
  // Outside the phone: the log, the filter, Filters (the levels and the area), Pause, and Log options (Wrap long lines, Copy shown lines) on
  // one row, the status with the errors under it.
  const bar = <>
    <div class="server-log-bar">
      <MenuButton as="span" anchor="server-log-anchor" look="bar" class="server-log-source" name={t('log.sourceShown.label', { source: sourceLabel })} menuName={t('log.source.label')} icon="output" label={sourceLabel} menu="">
        {(close) =>
          LOG_SOURCES.map((one) => (
            <MenuRow
              check="radio"
              checked={one.value === source}
              data={{ 'data-source': one.value }}
              label={t(one.label)}
              onClick={() => {
                choose(one.value);
                close(true);
              }}
            />
          ))
        }
      </MenuButton>
      {filterBox}
      <MenuButton as="span" anchor="server-log-anchor" {...filtersLook('server-log-filters', filtered, filterNames(filtered))} menuName={t('log.filters.label')} menu="server-log-filters-menu">
        {(close) => [
          <p class="menu-head">{t('log.levels.menuHead')}</p>,
          LEVELS.map(({ level, label }) => <MenuRow check="box" checked={levels.has(level)} data={{ 'data-level': level }} label={t(label)} onClick={() => toggle(level)} />),
          <p class="menu-head">{t('log.area.menuHead')}</p>,
          <MenuRow check="radio" checked={area === ''} data={{ 'data-area': '' }} label={t('log.allAreas.label')} onClick={() => setArea('')} />,
          areas.map((one) => <MenuRow check="radio" checked={area === one} data={{ 'data-area': one }} label={one} onClick={() => setArea(one)} />),
          <div class="menu-separator" role="separator"></div>,
          <MenuRow
            action="log-reset"
            disabled={filtered === 0}
            icon="discard"
            label={t('common.resetFilters.label')}
            onClick={() => {
              setLevels(new Set<Level>(DEFAULT_LEVELS));
              setArea('');
              close(true);
            }}
          />,
        ]}
      </MenuButton>
      {pause}
      <MenuButton as="span" anchor="server-log-anchor" look="icon" class="server-log-more" name={t('log.options.label')} title={t('log.options.label')} icon="ellipsis" menu="server-log-options-menu">
        {(close) => [
          <MenuRow check="box" checked={wrap} action="log-wrap" label={t('log.wrap.label')} onClick={() => setWrap(!wrap)} />,
          <MenuRow
            action="log-copy"
            disabled={shown.length === 0}
            icon="copy"
            label={t('log.copyShown.label')}
            onClick={() => {
              void copy();
              close(true);
            }}
          />,
        ]}
      </MenuButton>
    </div>
    <p class="server-log-note server-log-live" role="status">{live}{' · '}{matches}{further}{errorsButton === null ? null : <>{' · '}{errorsButton}</>}</p>
  </>;
  const closeSheet = (): void => setSheetOpen(false);
  const sheet = !sheetShown ? null : (
    <ModalFrame
      title={t('log.filters.label')}
      titleId="server-log-filters-title"
      dismiss={closeSheet}
      escape={closeSheet}
      wide="server-log-sheet"
      buttons={<>
        <button type="button" class="dialog-button" disabled={changed === 0} onClick={reset}>{t('common.reset.label')}</button>
        <button type="button" class="dialog-button primary" onClick={closeSheet}>{t('common.done.label')}</button>
      </>}
    >
      <div class="dialog-field">
        <label class="dialog-label" for="server-log-sheet-source">{t('log.source.label')}</label>
        <select id="server-log-sheet-source" class="dialog-select" value={source} onChange={(event) => choose(event.currentTarget.value as Source)}>
          {sourceOptions}
        </select>
      </div>
      <fieldset class="dialog-field">
        <legend>{t('log.levels.label')}</legend>
        <div class="server-log-levels">{levelChips}</div>
        {errorsButton}
      </fieldset>
      <div class="dialog-field">
        <label class="dialog-label" for="server-log-sheet-area">{t('log.area.label')}</label>
        <select id="server-log-sheet-area" class="dialog-select" value={area} onChange={(event) => setArea(event.currentTarget.value)}>
          {areaOptions}
        </select>
      </div>
      <div class="dialog-field dialog-card">
        <label class="dialog-choice"><input type="checkbox" checked={wrap} onChange={(event) => setWrap(event.currentTarget.checked)} /><span class="dialog-choice-label">{t('log.wrap.label')}</span></label>
      </div>
      <div class="dialog-buttons server-log-sheet-actions">
        <button type="button" class="dialog-button" onClick={() => void copy()} disabled={shown.length === 0}>{t('log.copyShown.label')}</button>
      </div>
    </ModalFrame>
  );

  let day = '';

  return (
    <div class="server-log">
      {phone ? phoneBar : bar}
      {m.note === null ? null : <p class="dialog-detail">{m.note}</p>}
      <div class={`server-log-output${wrap ? ' wrap' : ''}`} ref={output} tabIndex={0} role="log" aria-label={t('log.output.label')} onScroll={(event) => {
        const node = event.currentTarget;
        const atEnd = node.scrollHeight - node.scrollTop - node.clientHeight < 24;
        if (atEnd && scrolledUp) {
          setScrolledUp(false);
          // Also when only a partial last line changed, which counts as no new line.
          if (!paused && model.current.latest !== model.current.drawn) toLatest();
        } else if (!atEnd && !scrolledUp) setScrolledUp(true);
      }}>
        {canLoadEarlier || m.limited || (m.latest.length >= LOG_MAX_LINES && !m.atStart)
          ? <div class="server-log-earlier">
            {m.latest.length >= LOG_MAX_LINES
              ? <span class="dialog-detail">{t('log.newestOnly.note', { lines: LOG_MAX_LINES })}</span>
              : m.limited
                ? <span class="dialog-detail" data-tip={t('log.tailOnly.tip')}>{t('log.tailOnly.note')}</span>
                : <button type="button" class="dialog-button" disabled={earlierAsked} aria-busy={earlierWorking ? 'true' : undefined} onClick={() => {
                askEarlier(true);
                kick.current();
              }}>{t('log.loadEarlier.label')}</button>}
          </div>
          : null}
        {shownRows.map((row) => {
          const date = row.at === null ? '' : row.at.toLocaleDateString(pageLocale(), { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
          const divider = date !== '' && date !== day && !row.continued ? <div class="server-log-day">{date}</div> : null;
          if (date !== '' && !row.continued) day = date;
          return (
            <>
              {divider}
              {row.continued || row.at === null
                ? <div class={`server-log-line continued level-${row.level}`}>{row.raw}</div>
                : <div class={`server-log-line level-${row.level}`} data-tip={row.at.toISOString()}><span class="server-log-time">{row.at.toLocaleTimeString(pageLocale())}</span> <span class="server-log-level">{row.level.padEnd(5)}</span> {row.text}</div>}
            </>
          );
        })}
      </div>
      {sheetHost === undefined ? sheet : createPortal(sheet, sheetHost.host)}
    </div>
  );
}
