// The Volant Code plugin index (design § 1 and § 3.4), read with the operator's `gh`: plugins.json, whose repository IDs alone decide which
// plugins are listed, and status.json and reports.json, which Browse and the installed rows show and which decide nothing.
import { t } from '@volant/shared/language/serverTexts';
import type { Exec } from '@volant/domain/contract/harness';
import { PLUGIN_ID } from '@volant/domain/settings/settings';

export const INDEX_REPO = 'jehhynes/volant-plugin-index';

/** Browse's read of the index stays this long, unless a part of it failed. */
const KEEP_MS = 10 * 60_000;
const API_MS = 30_000;

/** An entry of plugins.json, as Volant Code reads it. */
export interface IndexEntry {
  id: string;
  name: string;
  description: string;
  author: string;
  repository: string;
  repoId: number;
}

/** The index as Browse shows it: the entries, each one's status and reports by ID, or null for a file that could not be read. */
export interface IndexView {
  entries: IndexEntry[];
  status: Record<string, IndexStatus> | null;
  reports: Record<string, { open: number; url: string }> | null;
}

/** status.json's word on an entry, for display: its availability, its repository's current owner and license, and its latest release. */
export interface IndexStatus {
  available: true | string;
  owner: string | null;
  license: string | null;
  latest: { tag: string; publishedAt: string | null } | null;
}

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** An entry of status.json, or null for one Volant Code cannot read. */
const statusOf = (one: Record<string, unknown>): IndexStatus | null => {
  const latest = one['latest'];

  return one['available'] === true || typeof one['available'] === 'string'
    ? { available: one['available'], owner: text(one['owner']), license: text(one['license']), latest: isObject(latest) && typeof latest['tag'] === 'string' ? { tag: latest['tag'], publishedAt: text(latest['publishedAt']) } : null }
    : null;
};

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const isEntry = (value: unknown): value is IndexEntry =>
  isObject(value) && typeof value['id'] === 'string' && PLUGIN_ID.test(value['id']) && ['name', 'description', 'author', 'repository'].every((key) => typeof value[key] === 'string') && Number.isSafeInteger(value['repoId']);

/** `value`'s keys whose values `read` accepts, each as `read` answers it. */
function recordOf<T>(value: unknown, read: (one: Record<string, unknown>) => T | null): Record<string, T> | null {
  if (!isObject(value)) return null;

  return Object.fromEntries(Object.entries(value).flatMap(([key, one]) => {
    const got = isObject(one) ? read(one) : null;

    return got === null ? [] : [[key, got]];
  }));
}

export class PluginIndex {
  #kept: { at: number; view: IndexView } | null = null;

  constructor(private readonly exec: Exec, private readonly now: () => number) {}

  /** The index file `name` as JSON, or why it was not read. */
  async #file(name: string): Promise<{ value: unknown } | { error: string }> {
    const result = await this.exec('gh', ['api', '-H', 'Accept: application/vnd.github.raw+json', `repos/${INDEX_REPO}/contents/${name}`], { timeoutMs: API_MS });
    const said = (result.stderr.trim() || result.stdout.trim()).replace(/^gh: /, '');

    if (result.missing) return { error: t('plugins.gh.missing.error') };
    if (result.code === 4 || /gh auth login/.test(said)) return { error: t('plugins.gh.signIn.error') };
    if (result.timedOut) return { error: t('plugins.gh.noAnswer.error', { seconds: API_MS / 1000 }) };
    if (result.code !== 0) return { error: t('plugins.gh.answered.error', { why: said || t('plugins.gh.exited.error', { code: String(result.code) }) }) };

    try {
      return { value: JSON.parse(result.stdout) };
    } catch {
      return { error: t('plugins.index.notJson.error', { file: name }) };
    }
  }

  /** plugins.json, read now: its entries, or why it was not read. */
  async entries(): Promise<{ value: IndexEntry[] } | { error: string }> {
    const read = await this.#file('plugins.json');

    if ('error' in read) return { error: t('plugins.index.unread.error', { why: read.error }) };
    // An entry it cannot read could be a listed repository's, so the index counts as unread rather than leaving the entry out.
    return Array.isArray(read.value) && read.value.every(isEntry) ? { value: read.value } : { error: t('plugins.index.badShape.error') };
  }

  /** The index with its status and reports, read again after 10 minutes, or at once where a part of it failed; or why plugins.json was not read. */
  async read(): Promise<{ value: IndexView } | { error: string }> {
    if (this.#kept !== null && this.now() - this.#kept.at < KEEP_MS) return { value: this.#kept.view };

    const [entries, status, reports] = await Promise.all([this.entries(), this.#file('status.json'), this.#file('reports.json')]);

    if ('error' in entries) return entries;

    const view: IndexView = {
      entries: entries.value,
      status: 'error' in status ? null : recordOf(status.value, statusOf),
      reports: 'error' in reports ? null : recordOf(reports.value, (one) => (Number.isSafeInteger(one['open']) && (one['open'] as number) >= 0 && typeof one['url'] === 'string' && /^https:\/\/github\.com\//.test(one['url']) ? { open: one['open'] as number, url: one['url'] } : null)),
    };

    this.#kept = view.status === null || view.reports === null ? null : { at: this.now(), view };
    return { value: view };
  }
}
