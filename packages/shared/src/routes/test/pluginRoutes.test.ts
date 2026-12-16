import { describe, expect, it } from 'vitest';
import { objectOf, absentOr, stringSchema } from '../schema.js';
import { pluginSlotsSchema } from '../pluginRoutes.js';

describe('pluginSlotsSchema', () => {
  it("reads an older server's slots, whose app held a frame, as a plugin with no page module", () => {
    expect(pluginSlotsSchema.parse({ id: 'week-log', name: 'Week log', app: { icon: { codicon: 'calendar' }, entry: 'app.html' } })).toEqual({ value: { id: 'week-log', name: 'Week log' } });
  });

  it("gives an older page's schema a newer server's slots without the page module it cannot run", () => {
    const older = objectOf<{ id: string; name: string; app?: { icon: unknown; entry: string } }>({ id: stringSchema, name: stringSchema, app: absentOr(objectOf<{ icon: unknown; entry: string }>({ icon: { parse: (value) => ({ value }) }, entry: stringSchema })) });

    expect(older.parse({ id: 'meter', name: 'Meter', native: { hash: '0123456789abcdef', app: { icon: { codicon: 'pulse' } } } })).toEqual({ value: { id: 'meter', name: 'Meter' } });
    expect(pluginSlotsSchema.parse({ id: 'meter', name: 'Meter', native: { hash: null, off: true } })).toEqual({ value: { id: 'meter', name: 'Meter', native: { hash: null, off: true } } });
  });
});
