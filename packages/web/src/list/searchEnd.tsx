// The end of the list while a search or a time range past the Done list applies (search.ts).
import { pageLocale, t } from '../language/pageTexts.js';
import { RANGES } from './search.js';
import type { ListSearch } from './search.js';

/**
 * What found nothing, how far back the list goes, Searching… or the server's refusal, and how to see more. The line that says how far back moves
 * with each Show more, whose rows can all be of hidden sources (operator decision 2026-12-29). `empty`: whether the list shows no row.
 */
export function SearchEnd({ search, empty }: { search: ListSearch; empty: boolean }) {
  const shown = search.get();
  const filter = shown.filter.trim();

  const last = RANGES.length - 1;

  if (filter === '' && shown.range === 0) {
    return null;
  }

  const none = filter !== '' && empty && !shown.pending;
  // The server caps what it returns before the page leaves out the hidden sources' rows, so a shown source's matches can be missing.
  const selected = search.hiddenSources().length > 0;
  const range = t(RANGES[shown.range]!).toLowerCase();
  const noneText = shown.more && selected
    ? t('list.search.noneReturned.empty', { text: filter })
    : shown.range === last
      ? t(selected ? 'list.search.noneInSources.empty' : 'list.search.none.empty', { text: filter })
      : t(selected ? 'list.search.noneInSourcesRange.empty' : 'list.search.noneInRange.empty', { text: filter, range });
  const coverage =
    shown.through === null
      ? null
      : shown.through === 0
        ? t('list.search.all.note')
        : t('list.search.through.note', { date: new Date(shown.through).toLocaleDateString(pageLocale(), { year: 'numeric', month: 'long', day: 'numeric' }) });
  const note = shown.pending ? t(filter === '' ? 'common.loading.status' : 'common.searching.status') : shown.error;
  const links = [
    shown.more ? (
      <button type="button" class="link" data-action="list-search-more" disabled={shown.pending} onClick={search.showMore}>
        {t('common.showMore.label')}
      </button>
    ) : filter !== '' && shown.range < last ? (
      <button type="button" class="link" data-action="list-search-further" disabled={shown.pending} onClick={() => search.setRange(shown.range + 1, true)}>
        {t('list.search.further.label')}
      </button>
    ) : null,
    none && !shown.more && shown.range < last - 1 ? (
      <button type="button" class="link" data-action="list-search-all" onClick={() => search.setRange(last)}>
        {t('list.range.all.label')}
      </button>
    ) : null,
    none ? (
      <button type="button" class="link" data-action="list-search-clear" onClick={(event) => {
        search.clear();
        // The link goes with the search it clears; the filter's button takes the focus.
        event.currentTarget.ownerDocument.querySelector<HTMLElement>('.search-toggle')?.focus();
      }}>
        {t('common.clearSearch.label')}
      </button>
    ) : null,
  ].filter((one) => one !== null);

  return (
    <div class="search-end" data-key="search-end" key="search-end">
      {/* An environment that did not answer may have matches. */}
      {none && shown.error === null ? <p class="search-none">{noneText}</p> : null}
      {coverage === null ? null : (
        <p class="search-note" role="status">
          {coverage}
        </p>
      )}
      {note === null ? null : (
        <p class="search-note" role="status">
          {note}
        </p>
      )}
      {links.length === 0 ? null : <div class="search-links">{links}</div>}
    </div>
  );
}
