// The name each CLI gives a session, read by its harness's title reader.
import type { TitleReader } from '@volant/domain/contract/harness';
import type { Session } from '@volant/domain/model';

export interface SessionTitlesDeps {
  /** Each harness's title reader, by the harness's ID; a session of a harness without one has no name. */
  readers: ReadonlyMap<string, TitleReader>;
}

/** Each session's name as its CLI shows it, from its harness's reader; null while the CLI has named it nothing. `version` rises whenever a name changes. */
export class SessionTitles {
  #shown = new Map<string, string | null>();
  version = 0;

  constructor(private readonly deps: SessionTitlesDeps) {}

  title(session: Pick<Session, 'id' | 'harness' | 'nativeSessionId' | 'retiredIds' | 'cwd'>): string | null {
    const title = this.deps.readers.get(session.harness)?.title(session) ?? null;

    if (this.#shown.has(session.id) && this.#shown.get(session.id) !== title) {
      this.version++;
    }

    this.#shown.set(session.id, title);
    return title;
  }
}
