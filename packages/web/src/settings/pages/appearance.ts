import { APPEARANCE_FIELDS, WEB_FIELDS } from '@volant/domain/settings/sections';
import { BACKGROUND_SCHEMES } from '@volant/shared/settings/backgroundScheme';
import { hiddenLanguage, t } from '../../language/pageTexts.js';
import { declaredAt, type Field, type Section } from '../fields.js';
import { fixedPage } from '../settingsPage.js';
import { backgroundFields } from './background.js';
import { themeField } from './theme.js';

/**
 * `web.language`, without the languages a release does not offer; none while only one language is left beside System, since the setting would
 * change nothing (operator decision 2026-12-27).
 */
function languageFields(): Field[] {
  const field = declaredAt(WEB_FIELDS, 'web', 'language');
  const options = (field.options ?? []).filter((option) => !hiddenLanguage(option.value));

  return options.length > 2 ? [{ ...field, options }] : [];
}

/**
 * The Appearance page: the language where there is a choice, the color scheme, which the page shows at once while Settings is open, with each scheme's theme, then each scheme's
 * background image behind the pages, with its Dim and Blur, which its block draws as sliders.
 */
function appearanceFields(): Section[] {
  return [
    ...(languageFields().length === 0 ? [] : [{ heading: '', fields: languageFields() }]),
    { heading: t('settings.theme.label'), block: 'themes', fields: [declaredAt(APPEARANCE_FIELDS, 'web.appearance', 'scheme'), themeField('light'), themeField('dark')] },
    { heading: t('settings.backgroundImage.label'), block: 'background', fields: BACKGROUND_SCHEMES.flatMap((scheme) => [backgroundFields(scheme).dim, backgroundFields(scheme).blur]) },
  ];
}

export const APPEARANCE = fixedPage('app', 'appearance', 'settings.appearance.page.label', 'settings.appearance.page.help', appearanceFields);
