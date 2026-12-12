/** The colour schemes the page follows, each with its own background image, Dim and Blur. */
export const BACKGROUND_SCHEMES = ['light', 'dark'] as const;

export type BackgroundScheme = (typeof BACKGROUND_SCHEMES)[number];

/** The colour scheme the page shows (`web.appearance.scheme`): `system` the device's light or dark setting, live, else the one named. */
export const SCHEME_CHOICES = ['system', ...BACKGROUND_SCHEMES] as const;

export type SchemeChoice = (typeof SCHEME_CHOICES)[number];
