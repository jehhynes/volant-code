import { describe, expect, it } from 'vitest';
import { rowControl } from '../rowControl.js';
import { Store } from '../../shell/store.js';

// Slices built from a store alone.
describe('the slices that wait for a work item to show', () => {
  it("keeps a row's control for its row only, gives it once, and gives none after a later control replaced it", () => {
    const control = rowControl(new Store());
    const ran: string[] = [];
    const wait = (key: string, name: string) => control.wait(key, () => ran.push(name), () => ran.push(`${name} dropped`));

    expect(control.waitsFor(null)).toBe(false);
    expect(control.take()).toBeNull();

    wait('item:1', 'first');
    wait('item:2', 'second');

    expect(control.waitsFor('item:1')).toBe(false);
    expect(control.waitsFor('item:2')).toBe(true);
    expect(control.waitsFor(null)).toBe(false);
    control.take()!.run();
    expect(ran).toEqual(['first dropped', 'second']);
    expect(control.waitsFor('item:2')).toBe(false);
    expect(control.take()).toBeNull();

    // Dropped, it says so once.
    wait('item:3', 'third');
    expect([control.drop(), control.drop()]).toEqual([true, false]);
    expect(ran).toEqual(['first dropped', 'second', 'third dropped']);
  });
});
