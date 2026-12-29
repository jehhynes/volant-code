import { REPO_FIELDS } from '@volant/domain/settings/sections';
import type { Issue, Json } from '@volant/shared/routes/settingsRoutes';
import { t } from '../../language/pageTexts.js';
import { Errors } from '../fieldRows.js';
import { type FieldOption, inWords, isObject, withCurrent } from '../fields.js';
import type { EditorState } from '../settingsModel.js';
import { type SettingsPage, fieldMessage, item, settingsPage } from '../settingsPage.js';
import type { Handlers } from '../settingsView.js';
import { HelpTip } from '../helpTip.js';

/** A `repos` entry as the page shows it; a key the entry lacks or holds as another type shows empty. */
export interface RepoRow {
  name: string;
  folder: string;
  /** The branch its changes are compared against; empty for the remote's default branch. */
  base: string;
  /** The folder of its prompt files; empty for none. */
  commandFolder: string;
  /** Its place in `repos`, which its fields' paths and errors name. */
  index: number;
}

/** Each column: its field, its help, and the help's ID, which each input of the column names. */
function allColumns() {
  const [name, folder, base, commandFolder] = REPO_FIELDS.map(inWords);

  return [
    { key: 'name', field: name!, help: name!.help, id: 'settings-field-repos-name-help' },
    { key: 'folder', field: folder!, help: folder!.help, id: 'settings-field-repos-folder-help' },
    { key: 'base', field: base!, help: t('settings.repos.baseColumn.help'), id: 'settings-field-repos-base-help' },
    { key: 'commandFolder', field: commandFolder!, help: commandFolder!.help, id: 'settings-field-repos-command-folder-help' },
  ] as const;
}

/**
 * The repositories of the project Settings edits, each with its place in `repos`; on a paired device, which reads no `repos`, the file's as the
 * server gave them.
 */
export function repoRows(state: EditorState): RepoRow[] {
  if (!state.local) {
    return (state.config.repos ?? []).flatMap((entry, index) => (state.inEdited(entry as Json) ? [{ name: entry.name, folder: entry.folder, base: entry.base ?? '', commandFolder: '', index }] : []));
  }

  const repos = state.value?.['repos'];
  const text = (value: Json | undefined): string => (typeof value === 'string' ? value : '');

  return Array.isArray(repos)
    ? repos.flatMap((entry, index) => (!state.inEdited(entry) ? [] : [isObject(entry) ? { name: text(entry['name']), folder: text(entry['folder']), base: text(entry['base']), commandFolder: text(entry['commandFolder']), index } : { name: '', folder: '', base: '', commandFolder: '', index }]))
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

  return withCurrent([{ value: '', label: t('settings.none.label') }, ...named.map((row) => ({ value: row.name, label: row.name, title: row.folder }))], current);
}

export const REPOS: SettingsPage = {
  category: 'project',
  key: 'repos',
  owns: ['repos'],
  holds: (page) => page === 'repos',
  entry: (state) => item(state, 'repos', t('settings.repos.page.label')),
  pages: () => ['repos'],
  paths: () => ['repos'],
  // Each row shows its entry's errors; a hidden repository's show with the page's own, as its row is not drawn.
  sections: (state) => [{ heading: '', block: 'repos', fields: [], errorPaths: repoRows(state).map((row) => `repos[${row.index}]`) }],
  view: (state) => settingsPage(state, t('settings.repos.page.label'), REPOS.sections!(state, 'repos'), state.local ? [{ command: 'add-repo', label: t('settings.repos.add.label'), primary: true }] : [], state.copyNotes(state.project), t('settings.repos.page.help')),
};

/**
 * The list: a row of Name, Folder, Base and Command folder for each repository, with Remove repository, the errors of that entry and a warning for a base this
 * clone lacks; Base suggests the repository's remote branches. Each column's label and help head it; on a phone, where each repository's
 * inputs stack, each input carries its label. Read-only on a paired device.
 */
export function ReposBlock({ state, on }: { state: EditorState; on: Handlers }) {
  const rows = repoRows(state);

  if (rows.length === 0) {
    return (
      <div class="settings-row">
        <p class="settings-help">{state.local ? t('settings.repos.noneYet.empty') : t('settings.repos.none.empty')}</p>
      </div>
    );
  }

  const errors = state.errors;
  const warnings = state.issues.filter((issue) => issue.scope === 'warning' && /^repos\[\d+\]\.base$/.test(issue.path));
  const branches = state.config.repoBranches ?? {};
  // A paired device does not read the command folders, which only this computer's page sets.
  const columns = state.local ? allColumns() : allColumns().filter((column) => column.key !== 'commandFolder');
  const line = `settings-row repo with-base${state.local ? ' with-commands' : ''}`; // not UI text: class names

  return (
    <>
      <div class={`${line} heading`}>
        {columns.map((column) => (
          <span class="settings-label settings-label-line">
            <span aria-hidden="true">{column.field.label}</span>
            <HelpTip id={column.id} label={column.field.label}>
              {column.help}
            </HelpTip>
          </span>
        ))}
      </div>
      {rows.map((row) => {
        const index = row.index;
        const own = errors.filter((issue) => repoIndex(issue) === index).map(fieldMessage);
        const warned = warnings.filter((issue) => repoIndex(issue) === index);
        const suggested = branches[row.folder] ?? [];

        return (
          <div class={line} data-path={`repos[${index}]`}>
            {state.local ? (
              <>
                {columns.map((column) => (
                  <label class="repo-cell">
                    <span class="repo-cell-label" aria-hidden="true">
                      {column.field.label}
                    </span>
                    <input
                      type="text"
                      class="settings-text"
                      aria-label={t('settings.repos.input.label', { column: column.field.label, number: index + 1 })}
                      aria-describedby={column.id}
                      placeholder={column.field.hint}
                      value={row[column.key]}
                      spellcheck={false}
                      list={column.key !== 'base' || suggested.length === 0 ? undefined : `repo-branches-${index}`}
                      onInput={(event) => on.editRepo(index, column.key, (event.currentTarget as HTMLInputElement).value)}
                    />
                  </label>
                ))}
                {suggested.length === 0 ? null : (
                  <datalist id={`repo-branches-${index}`}>
                    {suggested.map((name) => (
                      <option value={name} />
                    ))}
                  </datalist>
                )}
                <button type="button" class="dialog-button danger" aria-label={row.name === '' ? t('settings.repos.removeNumbered.label', { number: index + 1 }) : t('settings.repos.removeNamed.label', { name: row.name })} onClick={() => on.button({ command: 'remove-repo', label: t('settings.repos.remove.label'), argument: String(index) })}>
                  {t('settings.repos.remove.label')}
                </button>
              </>
            ) : (
              <>
                {columns.map((column) => (
                  <span class="repo-cell">
                    <span class="repo-cell-label">{column.field.label}</span>
                    <span class={column.key === 'name' ? 'settings-label' : `settings-help${column.key === 'folder' ? ' settings-file' : ''}`}>{column.key === 'base' && row.base === '' ? t('settings.repos.base.placeholder') : row[column.key]}</span>
                  </span>
                ))}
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
