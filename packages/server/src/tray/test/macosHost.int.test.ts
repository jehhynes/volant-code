import { afterEach, describe, expect, it } from 'vitest';
import { MACOS_HOST, macosHost } from '../hosts/macos.js';
import { TRAY_TEMPLATES } from '../icons.js';
import { trayView } from '../state.js';
import type { TrayIcon } from '../state.js';
import { spawnHost } from '../tray.js';
import type { HostIo } from '../tray.js';

const VIEW = trayView({ server: { kind: 'not-answering', pid: 18244 }, holder: { kind: 'not-answering', pid: 9120 }, autostart: true });
const CONFIRM = { confirm: { id: 'end-holder', title: 'Volant Code', text: 'End the terminal host?', ok: 'End terminal host' } };

/** The host script with `step` run every 100 ms, also while an alert shows, so a test presses its buttons without the accessibility permission. */
const withStep = (step: string): string =>
  MACOS_HOST.replace(
    /app\.run;\s*$/,
    () => `ObjC.registerSubclass({ name: 'TestStep', methods: { 'step:': { types: ['void', ['id']], implementation: guard(() => { ${step} }) } } });
$.NSRunLoop.currentRunLoop.addTimerForMode($.NSTimer.timerWithTimeIntervalTargetSelectorUserInfoRepeats(0.1, $.TestStep.alloc.init, 'step:', null, true), $.NSRunLoopCommonModes);
app.run;`,
  );

/** Presses the alert's button that `pick` finds, then says so on a line of its own. */
const pressing = (pick: string): string => `if (!app.modalWindow.isNil()) { const alertWindow = app.modalWindow; (${pick}).performClick(null); send({ pressed: true }); }`;
const titled = (title: string): string =>
  `(function find(view) { for (const child of view.subviews.js) { if (child.isKindOfClass($.NSButton) && child.title.js === '${title}') return child; const found = find(child); if (found) return found; } return null; })(alertWindow.contentView)`;

describe.runIf(process.platform === 'darwin')('the macOS tray host', () => {
  const hosts: HostIo[] = [];

  afterEach(() => hosts.splice(0).forEach((host) => host.close()));

  async function start(script?: string): Promise<{ host: HostIo; messages: Record<string, unknown>[] }> {
    const host = spawnHost(macosHost(script));
    const messages: Record<string, unknown>[] = [];

    hosts.push(host);
    host.onMessage((message) => messages.push(message));
    await expect.poll(() => messages, { timeout: 30_000 }).toContainEqual({ ready: true });

    return { host, messages };
  }

  it('takes a view with each icon, and exits when its stdin closes', async () => {
    const { host } = await start();

    for (const icon of Object.keys(TRAY_TEMPLATES) as TrayIcon[]) {
      host.send({ ...VIEW, icon, image: TRAY_TEMPLATES[icon] });
    }

    host.close();

    expect(await host.ended).toBe('it exited with code 0');
  }, 60_000);

  it('shows an alert whose buttons Return does not press, and exits on quit while it shows', async () => {
    const { host, messages } = await start(withStep('if (!app.modalWindow.isNil()) send({ alert: true, returnPresses: !app.modalWindow.defaultButtonCell.isNil() });'));

    host.send(CONFIRM);
    await expect.poll(() => messages, { timeout: 30_000 }).toContainEqual({ alert: true, returnPresses: false });
    host.send({ quit: true });

    expect(await host.ended).toBe('it exited with code 0');
  }, 60_000);

  it('ends with why when it cannot show a view', async () => {
    const { host } = await start();

    host.send({ ...VIEW, image: 'AAAA' });

    expect(await host.ended).toBe('it exited with code 1: Error: Cannot read the icon error');
  }, 60_000);

  it('sends the ID of a chosen menu item', async () => {
    const { host, messages } = await start(withStep('if (menu !== null) { menu.performActionForItemAtIndex(0); menu = null; }'));

    host.send({ ...VIEW, image: TRAY_TEMPLATES.error });

    await expect.poll(() => messages, { timeout: 30_000 }).toContainEqual({ menu: 'open' });
  }, 60_000);

  it.each([
    ['opens the page on a left click', '$.NSEventTypeLeftMouseDown, $.NSEventTypeLeftMouseUp', '0', { click: 'open' }],
    ['shows the menu on a right click', '$.NSEventTypeRightMouseDown, $.NSEventTypeRightMouseUp', '0', { menuShown: true }],
    ['shows the menu on a Control-click', '$.NSEventTypeLeftMouseDown, $.NSEventTypeLeftMouseUp', '$.NSEventModifierFlagControl', { menuShown: true }],
  ])('%s', async (_name, types, flags, expected) => {
    // Clicks once the menu bar has placed the item, then closes the menu it shows.
    const { host, messages } = await start(
      withStep(`
        this.steps = item === null ? 0 : (this.steps || 0) + 1;
        if (this.steps === 8) {
          for (const type of [${types}]) app.postEventAtStart($.NSEvent.mouseEventWithTypeLocationModifierFlagsTimestampWindowNumberContextEventNumberClickCountPressure(type, $.NSMakePoint(15, 12), ${flags}, $.NSProcessInfo.processInfo.systemUptime, item.button.window.windowNumber, null, 0, 1, 1), false);
        }
        if (this.steps > 8 && !item.menu.isNil()) { send({ menuShown: true }); item.menu.cancelTracking; }
      `),
    );

    host.send({ ...VIEW, image: TRAY_TEMPLATES.error });
    await expect.poll(() => messages, { timeout: 30_000 }).toContainEqual(expected);
    host.close();

    expect(await host.ended).toBe('it exited with code 0');
    expect(messages.some((message) => 'click' in message)).toBe('click' in expected);
  }, 60_000);

  it.each([
    ['nothing for Cancel', titled('Cancel'), false],
    ['the confirm for the red button', titled('End terminal host'), true],
  ])('sends %s', async (_name, pick, confirmed) => {
    const { host, messages } = await start(withStep(pressing(pick)));

    host.send(CONFIRM);
    await expect.poll(() => messages, { timeout: 30_000 }).toContainEqual({ pressed: true });
    // Handled only once the alert has closed and its answer, if any, was sent.
    host.send({ ...VIEW, image: 'AAAA' });
    await host.ended;

    expect(messages.filter((message) => 'confirmed' in message)).toEqual(confirmed ? [{ confirmed: 'end-holder' }] : []);
  }, 60_000);
});
