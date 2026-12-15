import { APPEARANCE_FIELDS } from '@volant/domain/settings/sections';
import { declaredAt, type Section } from '../fields.js';
import { fixedPage } from '../settingsPage.js';
import { BACKGROUND_SCHEME_FIELDS } from './background.js';
import { THEME_SCHEME_FIELDS } from './theme.js';

/**
 * The Appearance page: the colour scheme, which the page shows at once while Settings is open, then for each colour scheme its theme and the
 * background image behind the pages, with its Dim and Blur, which its block draws as sliders.
 */
function appearanceFields(): Section[] {
  return [
    { heading: '', fields: [declaredAt(APPEARANCE_FIELDS, 'web.appearance', 'scheme')] },
    { heading: 'Light', block: 'background', scheme: 'light', fields: [THEME_SCHEME_FIELDS.light, BACKGROUND_SCHEME_FIELDS.light.dim, BACKGROUND_SCHEME_FIELDS.light.blur] },
    { heading: 'Dark', block: 'background', scheme: 'dark', fields: [THEME_SCHEME_FIELDS.dark, BACKGROUND_SCHEME_FIELDS.dark.dim, BACKGROUND_SCHEME_FIELDS.dark.blur] },
  ];
}

export const APPEARANCE = fixedPage('App', 'appearance', 'Appearance', 'The colour scheme every device shows, and the theme and background image for each scheme.', appearanceFields);
