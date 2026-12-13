import { REPO_FIELDS } from '@volant/domain/settings/sections';
import type { Issue, Json } from '@volant/shared/routes/settingsRoutes';
import { Errors } from '../fieldRows.js';
import { type FieldOption, isObject, withCurrent } from '../fields.js';
import type { EditorState } from '../settingsModel.js';
import { type SettingsPage, item, settingsPage } from '../settingsPage.js';
import type { Handlers } from '../settingsView.js';
import { HelpTip } from '../helpTip.js';

/** A `repos` entry as the page shows it; a key the entry lacks or holds as another type shows empty. */
export interface RepoRow {
  name: string;
  folder: string;
  /** The branch its changes are compared against; empty for the remote's default branch. */
  base: string;
  /** Its place in `repos`, which its fields' paths and errors name. */
  index: number;
}

const LEDE = 'The repositories sessions run in, each with its main checkout and the branch its changes are compared against. Sources and schedules name them.';

const BASE_HELP = "A branch as git names it, such as origin/develop or upstream/main. Empty uses the remote's default branch: origin/HEAD, else origin/main, else origin/master. Nothing is fetched.";

/**
 * The repositories of the project Settings edits, each with its place in `repos`; on a paired device, which reads no `repos`, the file's as the
 * server gave them.
 */
export function repoRows(state: EditorState): RepoRow[] {
  if (!state.local) {
    return (state.config.repos ?? []).flatMap((entry, index) => (state.inEdited(entry as Json) ? [{ name: entry.name, folder: entry.folder, base: entry.base ?? '', index }] : []));
  }

  const repos = state.value?.['repos'];
  const text = (value: Json | undefined): string => (typeof value === 'string' ? value : '');

  return Array.isArray(repos)
    ? repos.flatMap((entry, index) => (!state.inEdited(entry) ? [] : [isObject(entry) ? { name: text(entry['name']), folder: text(entry['folder']), base: text(entry['base']), index } : { name: '', folder: '', base: '', index }]))
    : [];
}

/** The `repos` entry an issue names, such as 2 for `repos[2].folder`; null for an issue of the whole list or of another setting. */
export function repoIndex(issue: Issue): number | null {
  const index = /^repos\[(\d+)\]/.exec(issue.path)?.[1];

  return index === undefined ? null : Number(index);
}

/** A select's choices of the listed repositories, each with its folder as its tooltip, after None, keeping a chosen name the list lacks. */
export function repoOptions(state: EditorState, current: Json | undefined): FieldOption[] {
  const named = repoRows(state).filter((row) => row.name !== '');

  return withCurrent([{ value: '', label: 'None' }, ...named.map((row) => ({ value: row.name, label: row.name, title: row.folder }))], current);
}

export const REPOS: SettingsPage = {
  category: 'Work',
  key: 'repos',
  owns: ['repos'],
  holds: (page) => page === 'repos',
  entry: (state) => item(state, 'repos', 'Repositories'),
  pages: () => ['repos'],
  paths: () => ['repos'],
  view: (state) =>
    settingsPage(
      state,
      'Repositories',
      [{ heading: '', block: 'repos', fields: [] }],
      state.local ? [{ command: 'add-repo', label: 'Add repository', primary: true }] : [],
      [],
      LEDE,
      // A hidden repository's errors show with the page's own, as its row is not drawn.
      (issue) => repoRows(state).some((row) => row.index === repoIndex(issue)),
    ),
};

const [NAME, FOLDER, BASE] = REPO_FIELDS;
const BASE_HELP_ID = 'settings-field-repos-base-help';

/**
 * The list: a row of Name, Folder and Base for each repository, with Remove, the errors of that entry and a warning for a base this clone lacks;
 * Base suggests the repository's remote branches. Read-only on a paired device.
 */
export function ReposBlock({ state, on }: { state: EditorState; on: Handlers }) {
  const rows = repoRows(state);

  if (rows.length === 0) {
    return (
      <div class="settings-row">
        <p class="settings-help">{state.local ? 'No repositories yet. Add each repository sessions run in.' : 'No repositories.'}</p>
      </div>
    );
  }

  const errors = state.errors;
  const warnings = state.issues.filter((issue) => issue.scope === 'warning' && /^repos\[\d+\]\.base$/.test(issue.path));
  const branches = state.config.repoBranches ?? {};

  return (
    <>
      <div class="settings-row repo with-base heading">
        <span class="settings-help" aria-hidden="true">{NAME!.label}</span>
        <span class="settings-help" aria-hidden="true">{FOLDER!.label}</span>
        <span class="settings-help settings-label-line">
          <span aria-hidden="true">{BASE!.label}</span>
          <HelpTip id={BASE_HELP_ID} label={BASE!.label}>
            {BASE_HELP}
          </HelpTip>
        </span>
      </div>
      {rows.map((row) => {
        const index = row.index;
        const own = errors.filter((issue) => repoIndex(issue) === index).map((issue) => issue.message);
        const warned = warnings.filter((issue) => repoIndex(issue) === index);
        const suggested = branches[row.folder] ?? [];

        return (
          <div class="settings-row repo with-base" data-path={`repos[${index}]`}>
            {state.local ? (
              <>
                <input type="text" class="settings-text" aria-label={`${NAME!.label} of repository ${index + 1}`} title={NAME!.help} placeholder={NAME!.hint} value={row.name} onInput={(event) => on.editRepo(index, 'name', (event.currentTarget as HTMLInputElement).value)} />
                <input type="text" class="settings-text" aria-label={`${FOLDER!.label} of repository ${index + 1}`} title={FOLDER!.help} placeholder={FOLDER!.hint} value={row.folder} onInput={(event) => on.editRepo(index, 'folder', (event.currentTarget as HTMLInputElement).value)} />
                <input type="text" class="settings-text" aria-label={`${BASE!.label} of repository ${index + 1}`} title={BASE!.help} placeholder={BASE!.hint} value={row.base} aria-describedby={BASE_HELP_ID} spellcheck={false} list={suggested.length === 0 ? undefined : `repo-branches-${index}`} onInput={(event) => on.editRepo(index, 'base', (event.currentTarget as HTMLInputElement).value)} />
                {suggested.length === 0 ? null : (
                  <datalist id={`repo-branches-${index}`}>
                    {suggested.map((name) => (
                      <option value={name} />
                    ))}
                  </datalist>
                )}
                <button type="button" class="dialog-button danger" aria-label={`Remove ${row.name || `repository ${index + 1}`}`} onClick={() => on.button({ command: 'remove-repo', label: 'Remove', argument: String(index) })}>
                  Remove
                </button>
              </>
            ) : (
              <>
                <span class="settings-label">{row.name}</span>
                <span class="settings-help settings-file">{row.folder}</span>
                <span class="settings-help">{row.base === '' ? 'origin default' : row.base}</span>
              </>
            )}
            {own.length === 0 ? null : (
              <div class="settings-row-errors">
                <Errors errors={own} />
              </div>
            )}
            {warned.map((issue) => (
              <div class="field-warning" role="status">
                <span class="codicon codicon-warning" aria-hidden="true"></span>
                <span>{issue.message}</span>
              </div>
            ))}
          </div>
        );
      })}
    </>
  );
}
