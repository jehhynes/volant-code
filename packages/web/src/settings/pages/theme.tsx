import { THEME_FIELDS } from '@volant/domain/settings/sections';
import type { ThemeView, VsCodeThemeView } from '@volant/shared/routes/themeRoutes';
import { BACKGROUND_SCHEMES } from '@volant/shared/settings/backgroundScheme';
import type { BackgroundScheme } from '@volant/shared/settings/backgroundScheme';
import { Confirm } from '../../dialogs/confirm.js';
import { ModalFrame, pressPrimary } from '../../dialogs/modalFrame.js';
import { MenuButton, MenuRow } from '../../shell/menu.js';
import { showWorking } from '../../shell/working.js';
import { declaredAt, getAt, type Field, type FieldView } from '../fields.js';
import { Caption, Errors, FieldRow } from '../fieldRows.js';
import type { EditorState } from '../settingsModel.js';
import type { Handlers, View } from '../settingsView.js';

/** Each scheme's theme select, at `web.appearance.theme.<scheme>`. */
export const THEME_SCHEME_FIELDS = Object.fromEntries(BACKGROUND_SCHEMES.map((scheme) => [scheme, declaredAt(THEME_FIELDS, 'web.appearance.theme', scheme)])) as Readonly<Record<BackgroundScheme, Field>>;

const builtIn = (scheme: BackgroundScheme): string => `2026 ${scheme === 'light' ? 'Light' : 'Dark'}`;
const ratio = (value: number): string => `${value.toFixed(1)}:1`;

/**
 * Import VS Code theme…, opened from the Theme card: from VS Code, a list of the themes found on the environment's computer (null while
 * read) to pick from and search; from a file, a path typed; `replace` once the themes folder has a file of the theme's ID, so Import asks
 * to replace it; then the theme imported and what it could not take.
 */
export interface ThemeImport {
  kind: 'import';
  tab: 'vscode' | 'file';
  found: { themes: VsCodeThemeView[]; searched: string[] } | null;
  search: string;
  picked: string | null;
  path: string;
  busy: boolean;
  error: string | null;
  replace: boolean;
  result: { theme: ThemeView; notes: string[] } | null;
}

/** Remove…'s question for a themes folder file, with why the removal failed. */
export interface ThemeRemove {
  kind: 'remove';
  scheme: BackgroundScheme;
  id: string;
  label: string;
  path: string;
  busy: boolean;
  error: string | null;
}

export type ThemeDialog = ThemeImport | ThemeRemove;

/** What a theme dialog's controls do. */
export type ThemeDialogAction =
  | { kind: 'close' }
  | { kind: 'tab'; tab: ThemeImport['tab'] }
  | { kind: 'search'; text: string }
  | { kind: 'pick'; path: string }
  | { kind: 'path'; text: string }
  | { kind: 'import' }
  | { kind: 'use' }
  | { kind: 'remove' };

const GROUP_LABELS: Record<VsCodeThemeView['group'], string> = { used: 'Used in VS Code', installed: 'Installed', 'built-in': 'Built in' };

/** The themes found, as the search narrows them, grouped as Used in VS Code, Installed and Built in. */
function FoundThemes({ dialog, on }: { dialog: ThemeImport; on: (action: ThemeDialogAction) => void }) {
  if (dialog.found === null) return <p class="settings-help">Looking for VS Code's themes…</p>;
  const words = dialog.search.toLowerCase().split(/\s+/).filter((word) => word !== '');
  const shown = dialog.found.themes.filter((theme) => words.every((word) => `${theme.label} ${theme.extension}`.toLowerCase().includes(word)));
  const products = [...new Set(dialog.found.themes.map((theme) => theme.product))];

  if (dialog.found.themes.length === 0) {
    return <p class="settings-help">No VS Code, VS Code Insiders or VSCodium themes were found on this environment's computer{dialog.found.searched.length === 0 ? '' : ` in ${dialog.found.searched.join(', ')}`}. Choose From a file to import a theme file.</p>;
  }

  return (
    <>
      <input type="search" class="dialog-input" data-action="theme-import-search" aria-label="Search themes" placeholder="Search themes" value={dialog.search} autocomplete="off" spellcheck={false} disabled={dialog.busy} onInput={(event) => on({ kind: 'search', text: event.currentTarget.value })} />
      <div class="settings-theme-found scroll" role="listbox" aria-label="VS Code themes">
        {(['used', 'installed', 'built-in'] as const).map((group) => {
          const rows = shown.filter((theme) => theme.group === group);

          return rows.length === 0 ? null : (
            <div role="group" aria-label={GROUP_LABELS[group]}>
              <div class="settings-theme-found-group" aria-hidden="true">
                {GROUP_LABELS[group]}
              </div>
              {rows.map((theme) => (
                <button type="button" role="option" class="settings-theme-found-row" aria-selected={theme.path === dialog.picked} disabled={dialog.busy} data-tip={theme.path} onClick={() => on({ kind: 'pick', path: theme.path })} onDblClick={(event) => pressPrimary(event.currentTarget)}>
                  <span class="settings-theme-found-label">{theme.label}</span>
                  <span class="settings-theme-found-meta">
                    {[theme.scheme === 'light' ? 'light' : '', theme.extension, products.length > 1 ? theme.product : ''].filter((part) => part !== '').join(' · ')}
                  </span>
                </button>
              ))}
            </div>
          );
        })}
        {shown.length === 0 ? <p class="settings-help settings-theme-found-none">No theme matches.</p> : null}
      </div>
      <p class="settings-help">
        {dialog.found.themes.length} {dialog.found.themes.length === 1 ? 'theme' : 'themes'} from {products.join(', ')} on this environment's computer.
      </p>
    </>
  );
}

/** What Import wrote: the file, a light or dark theme, how much it sets, what it could not take and its contrast failures; then Use for its scheme. */
function Imported({ result }: { result: NonNullable<ThemeImport['result']> }) {
  const { theme, notes } = result;
  const scheme = theme.scheme ?? 'dark';

  return (
    <>
      <p class="dialog-detail">
        Imported {theme.label} as <code>{theme.path}</code>, a {scheme} theme.
      </p>
      <p class="settings-help">
        {theme.coverage.set} of {theme.coverage.total} colors; {theme.coverage.total - theme.coverage.set} keep {builtIn(scheme)}'s.
      </p>
      {notes.map((note) => (
        <p class="settings-help">{note}</p>
      ))}
      {theme.contrast.length === 0 ? null : (
        <>
          <p class="settings-note">{theme.contrast.length === 1 ? 'One pair is' : `${theme.contrast.length} pairs are`} under the page's contrast:</p>
          <ul class="settings-theme-list settings-note">
            {theme.contrast.map((failure) => (
              <li>
                {failure.label}: {ratio(failure.ratio)}, under {ratio(failure.min)} ({failure.text} on {failure.background})
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

/** Import VS Code theme… and Remove…'s question, over Settings. */
export function ThemeDialogView({ dialog, on }: { dialog: ThemeDialog; on: (action: ThemeDialogAction) => Promise<unknown> | void }) {
  const close = (): void => void on({ kind: 'close' });

  if (dialog.kind === 'remove') {
    return (
      <Confirm title={`Remove ${dialog.label}?`} titleId="settings-ask-title" backdrop="settings-ask" go="Remove" action="theme-remove-confirm" danger busy={dialog.busy} error={dialog.error} onGo={() => on({ kind: 'remove' })} onKeep={close}>
        <p class="dialog-detail">Deletes {dialog.path} and its token file. A bundled theme of its name shows in its place; else {builtIn(dialog.scheme)} once you save.</p>
      </Confirm>
    );
  }

  if (dialog.result !== null) {
    const scheme = dialog.result.theme.scheme ?? 'dark';

    return (
      <ModalFrame
        title="Import VS Code theme"
        titleId="settings-ask-title"
        dismiss={close}
        escape={close}
        backdrop="settings-ask"
        focus="[data-action='theme-import-use']"
        buttons={
          <>
            <button type="button" class="dialog-button" data-dismiss onClick={close}>
              Close
            </button>
            <button type="button" class="dialog-button primary" data-action="theme-import-use" onClick={() => on({ kind: 'use' })}>
              Use for {scheme === 'light' ? 'Light' : 'Dark'}
            </button>
          </>
        }
      >
        <Imported result={dialog.result} />
      </ModalFrame>
    );
  }

  const ready = dialog.tab === 'vscode' ? dialog.picked !== null : dialog.path.trim() !== '';
  const tab = (value: ThemeImport['tab'], label: string) => (
    <button type="button" data-action={`theme-import-${value}`} aria-pressed={dialog.tab === value} disabled={dialog.busy} onClick={() => on({ kind: 'tab', tab: value })}>
      {label}
    </button>
  );

  return (
    <ModalFrame
      title="Import VS Code theme"
      titleId="settings-ask-title"
      dismiss={close}
      escape={close}
      backdrop="settings-ask"
      wide="settings-theme-import"
      submit={() => document.querySelector<HTMLButtonElement>('[data-action="theme-import-go"]')?.click()}
      buttons={
        <>
          <button type="button" class="dialog-button" data-dismiss disabled={dialog.busy} onClick={close}>
            Cancel
          </button>
          <button type="button" class={`dialog-button primary${dialog.replace ? ' danger' : ''}`} data-action="theme-import-go" disabled={dialog.busy || !ready} onClick={(event) => showWorking(event.currentTarget, () => on({ kind: 'import' }))}>
            {dialog.replace ? 'Replace' : 'Import'}
          </button>
        </>
      }
    >
      <span class="file-toggle">
        {tab('vscode', 'From VS Code')}
        {tab('file', 'From a file')}
      </span>
      {dialog.tab === 'vscode' ? (
        <FoundThemes dialog={dialog} on={on} />
      ) : (
        <div class="dialog-field">
          <label class="dialog-label" for="settings-theme-import-path">
            Path
          </label>
          <input
            type="text"
            id="settings-theme-import-path"
            class="dialog-input"
            data-action="theme-import-path"
            value={dialog.path}
            disabled={dialog.busy}
            autocomplete="off"
            spellcheck={false}
            onInput={(event) => on({ kind: 'path', text: event.currentTarget.value })}
            onKeyDown={(event) => event.key === 'Enter' && pressPrimary(event.currentTarget)}
          />
          <p class="settings-help">A color theme's .json on this environment's computer. Themes it includes are read from beside it.</p>
        </div>
      )}
      {dialog.error === null ? null : (
        <p class="dialog-error" role="alert">
          {dialog.error}
        </p>
      )}
    </ModalFrame>
  );
}

/** What Settings says of a theme under its select: where it is, how much it sets, and each failure, problem and contrast pair under its minimum. */
function ThemeDetails({ theme, scheme }: { theme: ThemeView; scheme: BackgroundScheme }) {
  return (
    <div class="settings-theme-details">
      <p class="settings-help">{theme.path ?? 'Bundled.'}</p>
      {theme.error === null ? (
        <p class="settings-help">
          {theme.coverage.set} of {theme.coverage.total} colors; {theme.coverage.total - theme.coverage.set} keep {builtIn(scheme)}'s.
        </p>
      ) : (
        <p class="settings-field-error" role="alert">
          Line {theme.error.line}: {theme.error.message} {builtIn(scheme)} shows until it is fixed.
        </p>
      )}
      {theme.scheme !== null && theme.scheme !== scheme ? <p class="settings-field-error">This is a {theme.scheme} theme; {builtIn(scheme)} shows.</p> : null}
      {theme.tokensProblem === null ? null : <p class="settings-field-error">{theme.tokensProblem}</p>}
      {theme.problems.length === 0 ? null : (
        <ul class="settings-theme-list settings-field-error">
          {theme.problems.map((problem) => (
            <li>
              Line {problem.line}: {problem.message}
            </li>
          ))}
        </ul>
      )}
      {theme.contrast.length === 0 ? null : (
        <ul class="settings-theme-list settings-note">
          {theme.contrast.map((failure) => (
            <li>
              {failure.label}: {ratio(failure.ratio)}, under {ratio(failure.min)} ({failure.text} on {failure.background})
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Appearance's theme select for one color scheme: 2026's first, then the bundled themes and the themes folder's of that scheme, with what the
 * chosen one sets and where it fails, and a ⋯ menu: Copy to themes folder for a bundled one, after which the copy, of the same ID, is the one shown, or
 * Remove… for a themes folder file.
 */
function ThemeRow({ state, scheme, error, fieldErrors, on }: { state: EditorState; scheme: BackgroundScheme; error: string | null; fieldErrors: readonly string[]; on: Handlers }) {
  const field = THEME_SCHEME_FIELDS[scheme];
  const id = `settings-theme-${scheme}`;
  const themes = state.config.themes ?? [];
  const value = getAt(state.value, field.path);
  const chosen = typeof value === 'string' ? value : '';
  const listed = (preset: boolean) => themes.filter((theme) => theme.preset === preset && !(preset && theme.id.startsWith('2026-')) && (theme.scheme === scheme || theme.scheme === null || theme.id === chosen));
  const shown = themes.find((theme) => theme.id === (chosen === '' ? `2026-${scheme}` : chosen)) ?? null;
  const option = (theme: ThemeView) => (
    <option value={theme.id} selected={theme.id === chosen}>
      {theme.label}
      {theme.error === null ? '' : ' (has an error)'}
    </option>
  );

  return (
    <div class="settings-row select settings-theme" data-path={field.path}>
      <Caption id={id} label={field.label} help={field.help} labelFor={id} />
      <div class="settings-input">
        <select id={id} class="dialog-select settings-select" aria-describedby={`${id}-help`} onChange={(event) => on.edit(field, (event.currentTarget as HTMLSelectElement).value)}>
          <option value="" selected={chosen === ''}>
            {builtIn(scheme)} (built in)
          </option>
          {listed(false).length === 0 ? null : <optgroup label="Themes folder">{listed(false).map(option)}</optgroup>}
          <optgroup label="Bundled">{listed(true).map(option)}</optgroup>
          {chosen === '' || shown !== null ? null : (
            <option value={chosen} selected>
              {chosen} (missing)
            </option>
          )}
        </select>
        {shown === null ? null : (
          <MenuButton as="span" look="icon" action={`theme-more-${scheme}`} name={`${field.label} actions`} title={`${field.label} actions`} icon="ellipsis" menu="">
            {(close) =>
              shown.preset ? (
                <MenuRow action="theme-copy" icon="copy" label="Copy to themes folder" onClick={() => (close(true), on.copyTheme(scheme, shown.id))} />
              ) : (
                <MenuRow action="theme-remove" icon="trash" label="Remove…" onClick={() => (close(false), on.removeTheme(scheme, shown))} />
              )
            }
          </MenuButton>
        )}
      </div>
      <div class="settings-row-errors">
        {chosen !== '' && shown === null ? <p class="settings-field-error">No theme {chosen} is in {state.config.themesFolder} or among the bundled themes; {builtIn(scheme)} shows.</p> : null}
        {shown === null || chosen === '' ? null : <ThemeDetails theme={shown} scheme={scheme} />}
        {error === null ? null : (
          <span class="settings-field-error" role="alert">
            {error}
          </span>
        )}
        <Errors errors={fieldErrors} />
      </div>
    </div>
  );
}

/** Appearance's Theme card: the color scheme, each scheme's theme, and Import VS Code theme…, whose theme goes to its own scheme's select. */
export function ThemesBlock({ state, fields, view, on }: { state: EditorState; fields: readonly FieldView[]; view: View; on: Handlers }) {
  const errors = (field: Field): readonly string[] => fields.find((shown) => shown.field.path === field.path)?.errors ?? [];

  return (
    <>
      <FieldRow field={fields[0]!} view={view} on={on} />
      {BACKGROUND_SCHEMES.map((scheme) => (
        <ThemeRow state={state} scheme={scheme} error={view.themeError[scheme]} fieldErrors={errors(THEME_SCHEME_FIELDS[scheme])} on={on} />
      ))}
      <div class="settings-row">
        <span class="settings-label">Use a theme from VS Code</span>
        <button type="button" class="dialog-button" data-action="theme-import" onClick={() => on.importTheme()}>
          Import VS Code theme…
        </button>
      </div>
    </>
  );
}
