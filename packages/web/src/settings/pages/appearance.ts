import { APPEARANCE_FIELDS, WEB_FIELDS } from '@volant/domain/settings/sections';
import { BACKGROUND_SCHEMES } from '@volant/shared/settings/backgroundScheme';
import { hiddenLanguage } from '../../language/pageTexts.js';
import { declaredAt, type Field, type Section } from '../fields.js';
import { fixedPage } from '../settingsPage.js';
import { BACKGROUND_SCHEME_FIELDS } from './background.js';
import { THEME_SCHEME_FIELDS } from './theme.js';

/** `web.language`, without the languages a release does not offer. */
function languageField(): Field {
  const field = declaredAt(WEB_FIELDS, 'web', 'language');

  return { ...field, options: (field.options ?? []).filter((option) => !hiddenLanguage(option.value)) };
}

/**
 * The Appearance page: the language, the color scheme, which the page shows at once while Settings is open, with each scheme's theme, then each scheme's
 * background image behind the pages, with its Dim and Blur, which its block draws as sliders.
 */
function appearanceFields(): Section[] {
  return [
    { heading: '', fields: [languageField()] },
    { heading: 'Theme', block: 'themes', fields: [declaredAt(APPEARANCE_FIELDS, 'web.appearance', 'scheme'), THEME_SCHEME_FIELDS.light, THEME_SCHEME_FIELDS.dark] },
    { heading: 'Background image', block: 'background', fields: BACKGROUND_SCHEMES.flatMap((scheme) => [BACKGROUND_SCHEME_FIELDS[scheme].dim, BACKGROUND_SCHEME_FIELDS[scheme].blur]) },
  ];
}

export const APPEARANCE = fixedPage('App', 'appearance', 'Appearance', 'The language and color scheme every device shows, and the theme and background image for each scheme.', appearanceFields);
