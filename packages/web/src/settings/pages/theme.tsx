import type { PlainKey } from '@volant/shared/language/texts';
import { THEME_FIELDS } from '@volant/domain/settings/sections';
import type { ThemeView, VsCodeThemeView } from '@volant/shared/routes/themeRoutes';
import { BACKGROUND_SCHEMES } from '@volant/shared/settings/backgroundScheme';
import type { BackgroundScheme } from '@volant/shared/settings/backgroundScheme';
import { Confirm } from '../../dialogs/confirm.js';
import { ModalFrame, pressPrimary } from '../../dialogs/modalFrame.js';
import { t } from '../../language/pageTexts.js';
import { RichText } from '../../language/richText.js';
import { MenuButton, MenuRow } from '../../shell/menu.js';
import { showWorking } from '../../shell/working.js';
import { declaredAt, getAt, type Field, type FieldView } from '../fields.js';
import { Caption, Errors, FieldRow } from '../fieldRows.js';
import type { EditorState } from '../settingsModel.js';
import type { Handlers, View } from '../settingsView.js';

/** A scheme's theme select, at `web.appearance.theme.<scheme>`. */
export const themeField = (scheme: BackgroundScheme): Field => declaredAt(THEME_FIELDS, 'web.appearance.theme', scheme);

const builtIn = (scheme: BackgroundScheme): string => (scheme === 'light' ? t('settings.theme.light2026.label') : t('settings.theme.dark2026.label'));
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

const GROUP_LABELS = { used: 'settings.themeImport.inUse.label', installed: 'settings.plugin.installed.status', 'built-in': 'settings.theme.builtIn.label' } as const satisfies Record<VsCodeThemeView['group'], PlainKey>;

/** The themes found, as the search narrows them, grouped as Used in VS Code, Installed and Built in. */
function FoundThemes({ dialog, on }: { dialog: ThemeImport; on: (action: ThemeDialogAction) => void }) {
  if (dialog.found === null) return <p class="settings-help">{t('settings.themeImport.looking.status')}</p>;
  const words = dialog.search.toLowerCase().split(/\s+/).filter((word) => word !== '');
  const shown = dialog.found.themes.filter((theme) => words.every((word) => `${theme.label} ${theme.extension}`.toLowerCase().includes(word)));
  const products = [...new Set(dialog.found.themes.map((theme) => theme.product))];

  if (dialog.found.themes.length === 0) {
    return <p class="settings-help">{dialog.found.searched.length === 0 ? t('settings.themeImport.none.empty') : t('settings.themeImport.noneIn.empty', { folders: dialog.found.searched.join(', ') })}</p>;
  }

  return (
    <>
      <input type="search" class="dialog-input" data-action="theme-import-search" aria-label={t('settings.themeImport.search.label')} placeholder={t('settings.themeImport.search.label')} value={dialog.search} autocomplete="off" spellcheck={false} disabled={dialog.busy} onInput={(event) => on({ kind: 'search', text: event.currentTarget.value })} />
      <div class="settings-theme-found scroll" role="listbox" aria-label={t('settings.themeImport.found.label')}>
        {(['used', 'installed', 'built-in'] as const).map((group) => {
          const rows = shown.filter((theme) => theme.group === group);

          return rows.length === 0 ? null : (
            <div role="group" aria-label={t(GROUP_LABELS[group])}>
              <div class="settings-theme-found-group" aria-hidden="true">
                {t(GROUP_LABELS[group])}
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
        {shown.length === 0 ? <p class="settings-help settings-theme-found-none">{t('settings.themeImport.noMatch.empty')}</p> : null}
      </div>
      <p class="settings-help">
        {t('settings.themeImport.found.status', { count: dialog.found.themes.length, products: products.join(', ') })}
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
        <RichText text={scheme === 'light' ? t('settings.themeImport.importedLight.status', { theme: theme.label, path: theme.path ?? '' }) : t('settings.themeImport.importedDark.status', { theme: theme.label, path: theme.path ?? '' })} />
      </p>
      <p class="settings-help">
        {t('settings.theme.coverage.status', { set: theme.coverage.set, total: theme.coverage.total, kept: theme.coverage.total - theme.coverage.set, base: builtIn(scheme) })}
      </p>
      {notes.map((note) => (
        <p class="settings-help">{note}</p>
      ))}
      {theme.contrast.length === 0 ? null : (
        <>
          <p class="settings-note">{t('settings.theme.lowContrast.note', { count: theme.contrast.length })}</p>
          <ul class="settings-theme-list settings-note">
            {theme.contrast.map((failure) => (
              <li>
                {t('settings.theme.contrast.status', { pair: failure.label, ratio: ratio(failure.ratio), least: ratio(failure.min), text: failure.text, background: failure.background })}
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
      <Confirm title={t('settings.theme.remove.question', { name: dialog.label })} titleId="settings-ask-title" backdrop="settings-ask" go={t('common.remove.label')} action="theme-remove-confirm" danger busy={dialog.busy} error={dialog.error} onGo={() => on({ kind: 'remove' })} onKeep={close}>
        <p class="dialog-detail">{t('settings.theme.remove.note', { path: dialog.path, base: builtIn(dialog.scheme) })}</p>
      </Confirm>
    );
  }

  if (dialog.result !== null) {
    const scheme = dialog.result.theme.scheme ?? 'dark';

    return (
      <ModalFrame
        title={t('settings.themeImport.label')}
        titleId="settings-ask-title"
        dismiss={close}
        escape={close}
        backdrop="settings-ask"
        focus="[data-action='theme-import-use']"
        buttons={
          <>
            <button type="button" class="dialog-button" data-dismiss onClick={close}>
              {t('common.close.label')}
            </button>
            <button type="button" class="dialog-button primary" data-action="theme-import-use" onClick={() => on({ kind: 'use' })}>
              {t('settings.themeImport.useFor.label')} {scheme === 'light' ? t('settings.appearance.scheme.light.label') : t('settings.appearance.scheme.dark.label')}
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
      title={t('settings.themeImport.label')}
      titleId="settings-ask-title"
      dismiss={close}
      escape={close}
      backdrop="settings-ask"
      wide="settings-theme-import"
      submit={() => document.querySelector<HTMLButtonElement>('[data-action="theme-import-go"]')?.click()}
      buttons={
        <>
          <button type="button" class="dialog-button" data-dismiss disabled={dialog.busy} onClick={close}>
            {t('common.cancel.label')}
          </button>
          <button type="button" class={`dialog-button primary${dialog.replace ? ' danger' : ''}`} data-action="theme-import-go" disabled={dialog.busy || !ready} onClick={(event) => showWorking(event.currentTarget, () => on({ kind: 'import' }))}>
            {dialog.replace ? t('common.replace.label') : t('common.import.label')}
          </button>
        </>
      }
    >
      <span class="file-toggle">
        {tab('vscode', t('settings.themeImport.fromVsCode.label'))}
        {tab('file', t('settings.themeImport.fromFile.label'))}
      </span>
      {dialog.tab === 'vscode' ? (
        <FoundThemes dialog={dialog} on={on} />
      ) : (
        <div class="dialog-field">
          <label class="dialog-label" for="settings-theme-import-path">
            {t('settings.themeImport.path.label')}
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
          <p class="settings-help">{t('settings.themeImport.path.help')}</p>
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
      <p class="settings-help">{theme.path ?? t('settings.theme.bundled.status')}</p>
      {theme.error === null ? (
        <p class="settings-help">
          {t('settings.theme.coverage.status', { set: theme.coverage.set, total: theme.coverage.total, kept: theme.coverage.total - theme.coverage.set, base: builtIn(scheme) })}
        </p>
      ) : (
        <p class="settings-field-error" role="alert">
          {t('settings.theme.unreadable.error', { line: theme.error.line, why: theme.error.message, base: builtIn(scheme) })}
        </p>
      )}
      {theme.scheme !== null && theme.scheme !== scheme ? <p class="settings-field-error">{t('settings.theme.otherScheme.note', { scheme: theme.scheme, base: builtIn(scheme) })}</p> : null}
      {theme.tokensProblem === null ? null : <p class="settings-field-error">{theme.tokensProblem}</p>}
      {theme.problems.length === 0 ? null : (
        <ul class="settings-theme-list settings-field-error">
          {theme.problems.map((problem) => (
            <li>
              {t('settings.theme.problem.note', { line: problem.line, problem: problem.message })}
            </li>
          ))}
        </ul>
      )}
      {theme.contrast.length === 0 ? null : (
        <ul class="settings-theme-list settings-note">
          {theme.contrast.map((failure) => (
            <li>
              {t('settings.theme.contrast.status', { pair: failure.label, ratio: ratio(failure.ratio), least: ratio(failure.min), text: failure.text, background: failure.background })}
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
  const field = themeField(scheme);
  const id = `settings-theme-${scheme}`;
  const themes = state.config.themes ?? [];
  const value = getAt(state.value, field.path);
  const chosen = typeof value === 'string' ? value : '';
  const listed = (preset: boolean) => themes.filter((theme) => theme.preset === preset && !(preset && theme.id.startsWith('2026-')) && (theme.scheme === scheme || theme.scheme === null || theme.id === chosen));
  const shown = themes.find((theme) => theme.id === (chosen === '' ? `2026-${scheme}` : chosen)) ?? null;
  const option = (theme: ThemeView) => (
    <option value={theme.id} selected={theme.id === chosen}>
      {theme.error === null ? theme.label : t('settings.theme.hasError.label', { theme: theme.label })}
    </option>
  );

  return (
    <div class="settings-row select settings-theme" data-path={field.path}>
      <Caption id={id} label={field.label} help={field.help} labelFor={id} />
      <div class="settings-input">
        <select id={id} class="dialog-select settings-select" aria-describedby={`${id}-help`} onChange={(event) => on.edit(field, (event.currentTarget as HTMLSelectElement).value)}>
          <option value="" selected={chosen === ''}>
            {t('settings.theme.builtInNamed.label', { name: builtIn(scheme) })}
          </option>
          {listed(false).length === 0 ? null : <optgroup label={t('settings.theme.folder.label')}>{listed(false).map(option)}</optgroup>}
          <optgroup label={t('settings.theme.bundled.label')}>{listed(true).map(option)}</optgroup>
          {chosen === '' || shown !== null ? null : (
            <option value={chosen} selected>
              {t('settings.missingChoice.label', { value: chosen })}
            </option>
          )}
        </select>
        {shown === null ? null : (
          <MenuButton as="span" look="icon" action={`theme-more-${scheme}`} name={t('settings.theme.actions.label', { theme: field.label })} title={t('settings.theme.actions.label', { theme: field.label })} icon="ellipsis" menu="">
            {(close) =>
              shown.preset ? (
                <MenuRow action="theme-copy" icon="copy" label={t('settings.theme.copy.label')} onClick={() => (close(true), on.copyTheme(scheme, shown.id))} />
              ) : (
                <MenuRow action="theme-remove" icon="trash" label={t('settings.theme.removeFile.label')} onClick={() => (close(false), on.removeTheme(scheme, shown))} />
              )
            }
          </MenuButton>
        )}
      </div>
      <div class="settings-row-errors">
        {chosen !== '' && shown === null ? <p class="settings-field-error">{t('settings.theme.missing.error', { theme: chosen, folder: state.config.themesFolder ?? '', base: builtIn(scheme) })}</p> : null}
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
        <ThemeRow state={state} scheme={scheme} error={view.themeError[scheme]} fieldErrors={errors(themeField(scheme))} on={on} />
      ))}
      <div class="settings-row">
        <span class="settings-label">{t('settings.themeImport.use.label')}</span>
        <button type="button" class="dialog-button" data-action="theme-import" onClick={() => on.importTheme()}>
          {t('settings.themeImport.open.label')}
        </button>
      </div>
    </>
  );
}
