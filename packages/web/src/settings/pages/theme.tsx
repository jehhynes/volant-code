import { THEME_FIELDS } from '@volant/domain/settings/sections';
import type { ThemeView } from '@volant/shared/routes/themeRoutes';
import { BACKGROUND_SCHEMES } from '@volant/shared/settings/backgroundScheme';
import type { BackgroundScheme } from '@volant/shared/settings/backgroundScheme';
import { declaredAt, getAt, type Field } from '../fields.js';
import { Caption, Errors } from '../fieldRows.js';
import type { EditorState } from '../settingsModel.js';
import type { Handlers } from '../settingsView.js';

/** Each scheme's theme select, at `web.appearance.theme.<scheme>`. */
export const THEME_SCHEME_FIELDS = Object.fromEntries(BACKGROUND_SCHEMES.map((scheme) => [scheme, declaredAt(THEME_FIELDS, 'web.appearance.theme', scheme)])) as Readonly<Record<BackgroundScheme, Field>>;

const builtIn = (scheme: BackgroundScheme): string => `2026 ${scheme === 'light' ? 'Light' : 'Dark'}`;

/** What Settings says of a theme under its select: where it is, how much it sets, and each failure, problem and contrast pair under its minimum. */
function ThemeDetails({ theme, scheme }: { theme: ThemeView; scheme: BackgroundScheme }) {
  const ratio = (value: number): string => `${value.toFixed(1)}:1`;

  return (
    <div class="settings-theme-details">
      <p class="settings-help">{theme.path ?? 'Bundled.'}</p>
      {theme.error === null ? (
        <p class="settings-help">
          {theme.coverage.set} of {theme.coverage.total} colours; {theme.coverage.total - theme.coverage.set} keep {builtIn(scheme)}'s.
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
 * Appearance's theme select for one colour scheme: 2026's first, then the bundled themes and the themes folder's of that scheme, with what the
 * chosen one sets and where it fails, and Copy to themes folder for a bundled one, after which the copy, of the same ID, is the one shown.
 */
export function ThemeRow({ state, scheme, error, fieldErrors, on }: { state: EditorState; scheme: BackgroundScheme; error: string | null; fieldErrors: readonly string[]; on: Handlers }) {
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
        {shown?.preset === true ? (
          <button type="button" class="dialog-button" data-action="theme-copy" aria-label={`Copy ${shown.label} to the themes folder`} onClick={() => on.copyTheme(scheme, shown.id)}>
            Copy to themes folder
          </button>
        ) : null}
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
