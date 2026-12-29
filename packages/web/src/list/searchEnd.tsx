// The end of a search's results, after the list while the search filters it (search.ts).
import { t } from '../language/pageTexts.js';
import { RANGES } from './search.js';
import type { ListSearch } from './search.js';

/** What found nothing, Searching… or the server's refusal, and how to search further back; nothing without a search. `empty`: whether the list shows no row. */
export function SearchEnd({ search, empty }: { search: ListSearch; empty: boolean }) {
  const shown = search.get();
  const filter = shown.filter.trim();

  if (filter === '') {
    return null;
  }

  const last = RANGES.length - 1;
  const none = empty && !shown.pending;
  // The server caps what it returns before the page leaves out the hidden sources' rows, so a shown source's matches can be missing.
  const selected = search.hiddenSources().length > 0;
  const incomplete = shown.more && selected;
  const range = t(RANGES[shown.range]!).toLowerCase();
  const noneText = incomplete
    ? t('list.search.noneReturned.empty', { text: filter })
    : shown.range === last
      ? t(selected ? 'list.search.noneInSources.empty' : 'list.search.none.empty', { text: filter })
      : t(selected ? 'list.search.noneInSourcesRange.empty' : 'list.search.noneInRange.empty', { text: filter, range });
  const note = shown.error ?? (shown.pending ? t('common.searching.status') : incomplete ? t('list.search.incomplete.note') : shown.more ? t('list.search.more.note', { shown: shown.older.length }) : null);
  const links = [
    shown.range < last ? (
      <button type="button" class="link" data-action="list-search-further" onClick={() => search.setRange(shown.range + 1)}>
        {t('list.search.further.label')}
      </button>
    ) : null,
    none && shown.range < last - 1 ? (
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
      {none ? <p class="search-none">{noneText}</p> : null}
      {note === null ? null : (
        <p class="search-note" role="status">
          {note}
        </p>
      )}
      {links.length === 0 ? null : <div class="search-links">{links}</div>}
    </div>
  );
}
