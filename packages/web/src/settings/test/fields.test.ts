import type { OwnField } from '@volant/shared/settings/field';
import { expect, it } from 'vitest';
import { showPseudo } from '../../language/test/showPseudo.js';
import { declaredAt, declaredField } from '../fields.js';

const OWN: readonly OwnField[] = [
  { key: 'scheme', label: 'settings.appearance.scheme.label', type: 'select', help: 'settings.appearance.scheme.help', options: ['system', 'light'], optionLabels: { system: 'settings.appearance.scheme.system.label' } },
];

it("shows a field of Volant Code's own in the page's language", () => {
  expect(declaredAt(OWN, 'web.appearance', 'scheme')).toMatchObject({ path: 'web.appearance.scheme', label: 'Color scheme', options: [{ value: 'system', label: 'System' }, { value: 'light', label: 'light' }] });
  showPseudo();

  const field = declaredAt(OWN, 'web.appearance', 'scheme');

  expect([field.label, field.help, field.options![0]!.label]).toEqual([expect.stringMatching(/^\[Çöļöŕ/), expect.stringMatching(/^\[.*\]$/), expect.stringMatching(/^\[Šýšţéɱ/)]);
});

it("shows a plugin's field as the plugin wrote it, a text that is also a key too", () => {
  showPseudo();
  expect(declaredField({ key: 'days', label: 'Days to show', type: 'integer', help: 'settings.appearance.scheme.help' }, 'plugins.week-log.days')).toMatchObject({ label: 'Days to show', help: 'settings.appearance.scheme.help' });
});
