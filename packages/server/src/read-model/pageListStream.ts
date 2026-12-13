import { LIST } from '@volant/shared/routes/pageEvents';
import type { ProjectEntry } from '@volant/shared/routes/listHeaderRoutes';
import type { PageEvents } from '../page/pageEvents.js';
import type { PageHeader, PageListGroup } from './readModel.js';
import { rowsOf } from './readModel.js';

export interface PageListStreamDeps {
  /** The web page's list, in the read model's groups, with every project's rows. */
  list(): PageListGroup[];
  /** The list's header for a page that shows the projects `shown`: their sources and the bell's notices. */
  header(shown: readonly string[]): PageHeader;
  /** The projects this environment runs, which every page's selector lists, from the whole list. */
  projects(groups: readonly PageListGroup[]): ProjectEntry[];
  /** The projects the page that holds `key` shows (`PageScopes.projectsOf`). */
  projectsOf(key: string): readonly string[];
  /** Whether a connected page holds the key; only a page is sent the list. */
  isPage(key: string): boolean;
}

type ListEvent = { groups: PageListGroup[]; header: PageHeader; projects: ProjectEntry[] };

/**
 * The page's list on its streams: each page's list and header, of the projects it shows, with the projects this environment runs, in its
 * `hello`, and again as `list` to each page whose list, header or projects changed since it was last sent.
 */
export class PageListStream {
  constructor(
    private readonly pageEvents: Pick<PageEvents, 'register' | 'remember' | 'pages' | 'changedKeys' | 'notify'>,
    private readonly deps: PageListStreamDeps,
  ) {
    pageEvents.register({ hello: (key) => (deps.isPage(key) ? this.#hello(key) : {}) });
  }

  /** Sends each page its list when it, its header or the projects changed. */
  changed(): void {
    const pages = this.pageEvents.pages();

    if (pages.length === 0) {
      return;
    }

    const event = this.#events();

    for (const key of pages) {
      const mine = event(key);

      if (this.pageEvents.changedKeys([key], 'list', mine).length > 0) {
        this.pageEvents.notify(key, LIST, mine);
      }
    }
  }

  #hello(key: string): ListEvent {
    const event = this.#events()(key);

    this.pageEvents.remember(key, 'list', event);
    return event;
  }

  /** Each page's event from one read of the list, made once for each set of projects. */
  #events(): (key: string) => ListEvent {
    const groups = this.deps.list();
    const projects = this.deps.projects(groups);
    const made = new Map<string, ListEvent>();

    return (key) => {
      const shown = this.deps.projectsOf(key);
      const id = JSON.stringify(shown);
      const kept = made.get(id);

      if (kept !== undefined) {
        return kept;
      }

      const event = { groups: rowsOf(groups, shown), header: this.deps.header(shown), projects };

      made.set(id, event);
      return event;
    };
  }
}
