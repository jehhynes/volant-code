import { BACKGROUND_FIELDS } from '@volant/domain/settings/sections';
import { BACKGROUND_IMAGE, MAX_BACKGROUND_BYTES } from '@volant/shared/routes/backgroundRoutes';
import { BACKGROUND_SCHEMES } from '@volant/shared/settings/backgroundScheme';
import type { BackgroundScheme } from '@volant/shared/settings/backgroundScheme';
import { t } from '../../language/pageTexts.js';
import { declaredAt, getAt, type Field, type FieldView } from '../fields.js';
import { Caption, Errors } from '../fieldRows.js';
import type { EditorState } from '../settingsModel.js';
import type { Handlers } from '../settingsView.js';
import { showWorking } from '../../shell/working.js';

/** A scheme's background image as Settings shows it: its version, null with none, whether an upload or removal is on its way, and why the last one failed. */
export interface BackgroundSlot {
  image: string | null;
  busy: boolean;
  error: string | null;
}

/** Each color scheme's background image as Settings shows it. */
export type BackgroundView = Record<BackgroundScheme, BackgroundSlot>;

export const NO_BACKGROUND = (): BackgroundView => ({ light: { image: null, busy: false, error: null }, dark: { image: null, busy: false, error: null } });

/** A scheme's image's address for a version, which every page loads by: each version's own, so no browser shows an older one from its cache. */
export const backgroundAddress = (scheme: BackgroundScheme, version: string): string => `${BACKGROUND_IMAGE.path}?scheme=${scheme}&v=${encodeURIComponent(version)}`;

/** The file types Choose image… offers, which the server checks by their first bytes. */
const ACCEPT = 'image/png,image/jpeg,image/webp';

/** A scheme's Dim and Blur, at `web.background.<scheme>`. */
export const backgroundFields = (scheme: BackgroundScheme): { readonly dim: Field; readonly blur: Field } => ({
  dim: declaredAt(BACKGROUND_FIELDS, `web.background.${scheme}`, 'dim'),
  blur: declaredAt(BACKGROUND_FIELDS, `web.background.${scheme}`, 'blur'),
});

/** A declared integer's default, which the page uses while the key is unset. */
const defaultOf = (key: string): number => BACKGROUND_FIELDS.find((field) => field.key === key)!.default as number;

/** A scheme's Dim and Blur as the draft has them, their defaults where unset or not a number. */
export function backgroundValues(value: unknown, scheme: BackgroundScheme): { dim: number; blur: number } {
  const read = (field: Field, key: string): number => {
    const set = getAt(value as never, field.path);

    return typeof set === 'number' ? set : defaultOf(key);
  };

  return { dim: read(backgroundFields(scheme).dim, 'dim'), blur: read(backgroundFields(scheme).blur, 'blur') };
}

/** One slider: its label and help, the range, its value with its unit, and the errors that name it. */
function Slider({ field, value, min, max, unit, errors, on }: { field: Field; value: number; min: number; max: number; unit: string; errors: readonly string[]; on: Handlers }) {
  const id = `settings-field-${field.path.replace(/[^A-Za-z0-9_-]/g, '_')}`;

  return (
    <div class="settings-row range" data-path={field.path}>
      <Caption id={id} label={field.label} help={field.help} labelFor={id} />
      <div class="settings-input settings-range">
        <input type="range" id={id} min={min} max={max} step={1} value={value} aria-describedby={`${id}-help`} aria-valuetext={`${value} ${unit === '%' ? 'percent' : 'pixels'}`} onInput={(event) => on.edit(field, (event.currentTarget as HTMLInputElement).value)} />
        <output for={id} class="settings-range-value">
          {value}
          {unit === '%' ? '%' : ` ${unit}`}
        </output>
      </div>
      {errors.length === 0 ? null : (
        <div class="settings-row-errors">
          <Errors errors={errors} />
        </div>
      )}
    </div>
  );
}

/**
 * One color scheme's background image: Choose image… or Replace… and Remove, which take effect at once on every device, and its preview, of the
 * draft's Dim and Blur over that scheme's colors whichever scheme the device shows. Dim and Blur, which Save writes with the other settings,
 * show while there is an image, or while one has an error.
 */
function BackgroundCard({ state, scheme, background, fields, on }: { state: EditorState; scheme: BackgroundScheme; background: BackgroundSlot; fields: readonly FieldView[]; on: Handlers }) {
  const { dim, blur } = backgroundValues(state.value, scheme);
  const declared = backgroundFields(scheme);
  const errors = (field: Field): readonly string[] => fields.find((shown) => shown.field.path === field.path)?.errors ?? [];
  const range = (key: string) => BACKGROUND_FIELDS.find((field) => field.key === key)!;
  const screen = window.innerWidth > 0 ? window.innerWidth : 1920;
  const id = `settings-background-${scheme}-image`;

  return (
    <div class="settings-card settings-background" data-key={`settings-background-${scheme}`} data-scheme={scheme}>
      <div class="settings-background-head">
        <Caption id={id} label={scheme === 'light' ? t('settings.appearance.scheme.light.label') : t('settings.appearance.scheme.dark.label')} help={t('settings.backgroundImage.help', { megabytes: MAX_BACKGROUND_BYTES / (1024 * 1024), scheme })} />
        <span class="settings-browser-actions">
          <label class={`dialog-button background-choose${background.busy ? ' disabled' : ''}`}>
            {background.image === null ? t('settings.backgroundImage.choose.label') : t('settings.backgroundImage.replace.label')}
            <input
              type="file"
              accept={ACCEPT}
              aria-label={background.image === null ? t('settings.backgroundImage.chooseScheme.label', { scheme }) : t('settings.backgroundImage.replaceScheme.label', { scheme })}
              aria-describedby={`${id}-help`}
              disabled={background.busy}
              onChange={(event) => {
                const input = event.currentTarget as HTMLInputElement;
                const file = input.files?.[0];

                input.value = '';

                if (file !== undefined) on.setBackground(scheme, file);
              }}
            />
          </label>
          {background.image === null ? null : (
            <button type="button" class="dialog-button danger" aria-label={t('settings.backgroundImage.removeScheme.label', { scheme })} disabled={background.busy} onClick={(event) => showWorking(event.currentTarget, () => on.removeBackground(scheme))}>
              {t('common.remove.label')}
            </button>
          )}
        </span>
      </div>
      {background.image === null ? (
        <span class="background-thumb empty">{t('settings.backgroundImage.none.empty')}</span>
      ) : (
        <span class="background-thumb" style={{ '--vc-thumb-dim': `${dim}%`, '--vc-thumb-blur': `${((blur * 100) / screen).toFixed(3)}cqw` }}>
          <img src={backgroundAddress(scheme, background.image)} alt={t('settings.backgroundImage.shown.label', { scheme })} />
        </span>
      )}
      {background.error === null ? null : (
        <span class="settings-field-error" role="alert">
          {background.error}
        </span>
      )}
      {background.image === null && errors(declared.dim).length + errors(declared.blur).length === 0 ? null : (
        <>
          <Slider field={declared.dim} value={dim} min={range('dim').min!} max={range('dim').max!} unit="%" errors={errors(declared.dim)} on={on} />
          <Slider field={declared.blur} value={blur} min={range('blur').min!} max={range('blur').max!} unit="px" errors={errors(declared.blur)} on={on} />
        </>
      )}
    </div>
  );
}

/** Appearance's background images: a card for each color scheme, side by side where they fit. */
export function BackgroundBlock({ state, background, fields, on }: { state: EditorState; background: BackgroundView; fields: readonly FieldView[]; on: Handlers }) {
  return (
    <div class="settings-backgrounds">
      {BACKGROUND_SCHEMES.map((scheme) => (
        <BackgroundCard state={state} scheme={scheme} background={background[scheme]} fields={fields} on={on} />
      ))}
    </div>
  );
}
