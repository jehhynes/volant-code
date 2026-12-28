// The end of a search's results, after the list while the search filters it (search.ts).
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
  const where = incomplete ? ' in the results returned' : shown.range === last ? '' : ` in the ${RANGES[shown.range]!.toLowerCase()}`;
  const noneText = `No matches for “${filter}”${selected ? ' from the selected sources' : ''}${where}.`;
  const note = shown.error ?? (shown.pending ? 'Searching…' : incomplete ? 'There are more older matches than the search returned. Add words to the search to narrow it.' : shown.more ? `Newest ${shown.older.length} older matches shown.` : null);
  const links = [
    shown.range < last ? (
      <button type="button" class="link" data-action="list-search-further" onClick={() => search.setRange(shown.range + 1)}>
        Search further back
      </button>
    ) : null,
    none && shown.range < last - 1 ? (
      <button type="button" class="link" data-action="list-search-all" onClick={() => search.setRange(last)}>
        All time
      </button>
    ) : null,
    none ? (
      <button type="button" class="link" data-action="list-search-clear" onClick={(event) => {
        search.clear();
        // The link goes with the search it clears; the filter's button takes the focus.
        event.currentTarget.ownerDocument.querySelector<HTMLElement>('.search-toggle')?.focus();
      }}>
        Clear search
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
