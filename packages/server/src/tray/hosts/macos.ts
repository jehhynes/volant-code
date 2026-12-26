import type { HostCommand } from '../hosts.js';
import { TRAY_TEMPLATES } from '../icons.js';

/**
 * The macOS tray host, run by the system's osascript as JavaScript, which needs nothing installed: an NSStatusItem in the menu bar whose menu,
 * tooltip and icon each line on stdin sets, as JSON. It writes `{"ready":true}` as its run loop starts, `{"click":"open"}` for a left click,
 * `{"menu":"<id>"}` for a menu item, which a right or Control click shows, and `{"confirmed":"<id>"}` for a confirm's red button, one line each,
 * and exits when stdin closes or a line says `{"quit":true}`. Any error ends it with code 1 and the error on stderr, which the tray logs. It
 * reads stdin in the common run loop modes, so an open menu or alert holds no line back.
 */
export const MACOS_HOST = String.raw`
ObjC.import('Cocoa');
ObjC.import('stdlib');

const app = $.NSApplication.sharedApplication;
const input = $.NSFileHandle.fileHandleWithStandardInput;
const pending = $.NSMutableData.data;
const modes = $([$.NSRunLoopCommonModes]);
let item = null;
let menu = null;

function write(handle, text) {
  handle.writeData($(text + '\n').dataUsingEncoding($.NSUTF8StringEncoding));
}

function send(message) {
  write($.NSFileHandle.fileHandleWithStandardOutput, JSON.stringify(message));
}

// An exception in a callback would be printed and the host run on; this ends it instead.
const guard = (callback) => (argument) => {
  try {
    callback(argument);
  } catch (error) {
    write($.NSFileHandle.fileHandleWithStandardError, String(error));
    $.exit(1);
  }
};

function show(view) {
  if (item === null) {
    item = $.NSStatusBar.systemStatusBar.statusItemWithLength($.NSSquareStatusItemLength);
    item.button.target = target;
    item.button.action = 'clicked:';
    // An item with a menu of its own shows it on a left click too, so clicked() lends it one.
    item.button.sendActionOn($.NSEventMaskLeftMouseUp | $.NSEventMaskRightMouseUp);
  }
  const image = $.NSImage.alloc.initWithData($.NSData.alloc.initWithBase64EncodedStringOptions(view.image, 0));
  if (image.isNil()) throw new Error('Cannot read the icon ' + view.icon);
  image.size = $.NSMakeSize(18, 18);
  image.template = true;
  item.button.image = image;
  item.button.toolTip = view.tip;
  item.button.setAccessibilityLabel(view.tip);
  menu = $.NSMenu.alloc.init;
  menu.autoenablesItems = false;
  for (const entry of view.menu) {
    if (entry.separator) {
      menu.addItem($.NSMenuItem.separatorItem);
      continue;
    }
    const line = $.NSMenuItem.alloc.initWithTitleActionKeyEquivalent(entry.label, 'chosen:', '');
    line.target = target;
    line.enabled = entry.enabled !== false;
    line.state = entry.checked ? $.NSControlStateValueOn : $.NSControlStateValueOff;
    if (entry.id) line.representedObject = $(entry.id);
    menu.addItem(line);
  }
}

function clicked() {
  const event = app.currentEvent;
  if (event.type != $.NSEventTypeRightMouseUp && !(event.modifierFlags & $.NSEventModifierFlagControl)) {
    send({ click: 'open' });
    return;
  }
  item.menu = menu;
  item.button.performClick($());
  // $() is nil; null would be an NSNull, which is no menu.
  item.menu = $();
}

function confirm(ask) {
  const alert = $.NSAlert.alloc.init;
  alert.messageText = ask.title;
  alert.informativeText = ask.text;
  alert.addButtonWithTitle('Cancel');
  alert.addButtonWithTitle(ask.ok).hasDestructiveAction = true;
  app.activateIgnoringOtherApps(true);
  if (alert.runModal == $.NSAlertSecondButtonReturn) send({ confirmed: ask.id });
}

function read(notification) {
  const data = notification.userInfo.objectForKey($.NSFileHandleNotificationDataItem);
  if (data.length == 0) $.exit(0);
  pending.appendData(data);
  const text = $.NSString.alloc.initWithDataEncoding(pending, $.NSUTF8StringEncoding);
  const lines = !text.isNil() && text.js.endsWith('\n') ? text.js.split('\n') : [];
  if (lines.length > 0) pending.length = 0;
  // Read on before handling: a confirm holds this call until its alert closes.
  input.readInBackgroundAndNotifyForModes(modes);
  for (const line of lines) {
    if (line === '') continue;
    const message = JSON.parse(line);
    if (message.quit) $.exit(0);
    else if (message.confirm) confirm(message.confirm);
    else show(message);
  }
}

ObjC.registerSubclass({
  name: 'VolantTray',
  methods: {
    'clicked:': { types: ['void', ['id']], implementation: guard(clicked) },
    'chosen:': { types: ['void', ['id']], implementation: guard((line) => send({ menu: line.representedObject.js })) },
    'read:': { types: ['void', ['id']], implementation: guard(read) },
  },
});
const target = $.VolantTray.alloc.init;

app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
$.NSNotificationCenter.defaultCenter.addObserverSelectorNameObject(target, 'read:', $.NSFileHandleReadCompletionNotification, input);
input.readInBackgroundAndNotifyForModes(modes);
send({ ready: true });
app.run;
`;

/** osascript by its absolute path, with the script on its command line, so no file is written. */
export function macosHost(script = MACOS_HOST): HostCommand {
  return { command: '/usr/bin/osascript', args: ['-l', 'JavaScript', '-e', script], icons: TRAY_TEMPLATES };
}
