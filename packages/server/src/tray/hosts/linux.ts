import type { HostCommand } from '../hosts.js';
import { TRAY_PNGS } from '../icons.js';

/**
 * The Linux tray host, run by the system's Python 3 with only what a GNOME or KDE desktop ships (python3-gi, GTK 3): a StatusNotifierItem and
 * its dbusmenu, served on the session bus, whose menu, tooltip and icon each line on stdin sets, as JSON. It writes `{"ready":true}` once its
 * main loop runs, `{"click":"open"}` when the desktop activates the item (a double or middle click on GNOME, a left click on KDE),
 * `{"menu":"<id>"}` for a menu item and `{"confirmed":"<id>"}` for a confirm's red button, one line each, and exits when stdin closes or a line
 * says `{"quit":true}`. It registers with the StatusNotifierWatcher each time one appears, so a panel started after it still shows it. Any error
 * ends it with code 1 and the error on stderr, which the tray logs, as does a watcher refusing it or none appearing in time.
 */
export const LINUX_HOST = String.raw`
import base64, json, os, shutil, sys, tempfile, traceback, warnings

# Older PyGObject, as on Ubuntu 24.04, calls register_object deprecated, and a script run with -c shows its warnings; it works.
warnings.filterwarnings('ignore', message='Gio.DBusConnection.register_object is deprecated')

def fail(text):
    sys.stderr.write(text + '\n')
    sys.stderr.flush()
    shutil.rmtree(folder, ignore_errors=True)
    os._exit(1)

folder = tempfile.mkdtemp(prefix='volant-tray-')

try:
    import gi
    gi.require_version('Gtk', '3.0')
    from gi.repository import Gio, GLib, Gtk
except (ImportError, ValueError) as error:
    fail('Install python3-gi and gir1.2-gtk-3.0 for the tray icon: %s' % error)

# A tuple (ok, argv), so it is unpacked rather than tested.
ok, _ = Gtk.init_check([])
if not ok:
    fail('Cannot open the desktop display')

def guard(function):
    """GLib prints a callback's exception and runs on; this ends the host instead."""
    def run(*args):
        try:
            return function(*args)
        except Exception:
            fail(traceback.format_exc().strip())
    return run

def send(message):
    sys.stdout.write(json.dumps(message, separators=(',', ':')) + '\n')
    sys.stdout.flush()

ITEM = 'org.kde.StatusNotifierItem'
MENU = 'com.canonical.dbusmenu'
INTERFACES = Gio.DBusNodeInfo.new_for_xml('''<node>
<interface name="org.kde.StatusNotifierItem">
  <property name="Category" type="s" access="read"/><property name="Id" type="s" access="read"/>
  <property name="Title" type="s" access="read"/><property name="Status" type="s" access="read"/>
  <property name="WindowId" type="i" access="read"/><property name="IconThemePath" type="s" access="read"/>
  <property name="IconName" type="s" access="read"/><property name="ToolTip" type="(sa(iiay)ss)" access="read"/>
  <property name="ItemIsMenu" type="b" access="read"/><property name="Menu" type="o" access="read"/>
  <method name="ContextMenu"><arg type="i" direction="in"/><arg type="i" direction="in"/></method>
  <method name="Activate"><arg type="i" direction="in"/><arg type="i" direction="in"/></method>
  <method name="SecondaryActivate"><arg type="i" direction="in"/><arg type="i" direction="in"/></method>
  <method name="Scroll"><arg type="i" direction="in"/><arg type="s" direction="in"/></method>
  <signal name="NewIcon"/><signal name="NewToolTip"/><signal name="NewStatus"><arg type="s"/></signal>
</interface>
<interface name="com.canonical.dbusmenu">
  <property name="Version" type="u" access="read"/><property name="TextDirection" type="s" access="read"/>
  <property name="Status" type="s" access="read"/><property name="IconThemePath" type="as" access="read"/>
  <method name="GetLayout"><arg type="i" direction="in"/><arg type="i" direction="in"/><arg type="as" direction="in"/>
    <arg type="u" direction="out"/><arg type="(ia{sv}av)" direction="out"/></method>
  <method name="GetGroupProperties"><arg type="ai" direction="in"/><arg type="as" direction="in"/><arg type="a(ia{sv})" direction="out"/></method>
  <method name="GetProperty"><arg type="i" direction="in"/><arg type="s" direction="in"/><arg type="v" direction="out"/></method>
  <method name="Event"><arg type="i" direction="in"/><arg type="s" direction="in"/><arg type="v" direction="in"/><arg type="u" direction="in"/></method>
  <method name="EventGroup"><arg type="a(isvu)" direction="in"/><arg type="ai" direction="out"/></method>
  <method name="AboutToShow"><arg type="i" direction="in"/><arg type="b" direction="out"/></method>
  <method name="AboutToShowGroup"><arg type="ai" direction="in"/><arg type="ai" direction="out"/><arg type="ai" direction="out"/></method>
  <signal name="ItemsPropertiesUpdated"><arg type="a(ia{sv})"/><arg type="a(ias)"/></signal>
  <signal name="LayoutUpdated"><arg type="u"/><arg type="i"/></signal>
</interface>
</node>''').interfaces

# What the last view showed. Each menu entry keeps one dbusmenu ID while it is shown under the same key (its action, its status line's
# words, or which separator it is), so a click or a cached item the panel sends late names the entry it was shown as, never another.
shown = {'status': 'Passive', 'icon': '', 'tip': '', 'menu': [], 'revision': 0}
numbers = {}
V = GLib.Variant
# The dbusmenu defaults a panel may ask for although no entry sets them.
DEFAULTS = {'type': V('s', 'standard'), 'label': V('s', ''), 'enabled': V('b', True), 'visible': V('b', True)}

def item_property(_bus, _sender, _path, _interface, name):
    return {
        'Category': V('s', 'ApplicationStatus'), 'Id': V('s', 'volant-code'), 'Title': V('s', 'Volant Code'),
        'Status': V('s', shown['status']), 'WindowId': V('i', 0), 'IconThemePath': V('s', folder),
        'IconName': V('s', shown['icon']), 'ToolTip': V('(sa(iiay)ss)', ('', [], 'Volant Code', shown['tip'])),
        'ItemIsMenu': V('b', False), 'Menu': V('o', '/MenuBar'),
    }[name]

def item_call(_bus, _sender, _path, _interface, method, _parameters, invocation):
    if method in ('Activate', 'SecondaryActivate'):
        send({'click': 'open'})
    invocation.return_value(None)

def entry_properties(entry):
    if entry.get('separator'):
        return {'type': V('s', 'separator')}
    # dbusmenu reads _ as a mnemonic.
    properties = {'label': V('s', entry['label'].replace('_', '__')), 'enabled': V('b', entry.get('enabled') is not False)}
    if 'checked' in entry:
        properties['toggle-type'] = V('s', 'checkmark')
        properties['toggle-state'] = V('i', 1 if entry['checked'] else 0)
    return properties

def entries():
    return dict(shown['menu'])

def properties(number, names=()):
    properties = {'children-display': V('s', 'submenu')} if number == 0 else entry_properties(entries()[number])
    return {key: value for key, value in properties.items() if not names or key in names}

def layout(number, depth, names):
    children = [V('(ia{sv}av)', (child, properties(child, names), [])) for child, _entry in shown['menu']] if number == 0 and depth != 0 else []
    return (number, properties(number, names), children)

def clicked(number, event):
    entry = entries().get(number)
    if event == 'clicked' and entry is not None and 'id' in entry:
        send({'menu': entry['id']})

def menu_call(_bus, _sender, _path, _interface, method, parameters, invocation):
    arguments = parameters.unpack()
    known = lambda number: number == 0 or number in entries()
    def refuse(text):
        invocation.return_dbus_error('org.freedesktop.DBus.Error.InvalidArgs', text)
    if method == 'GetLayout':
        if not known(arguments[0]):
            return refuse('No menu item %d' % arguments[0])
        invocation.return_value(V('(u(ia{sv}av))', (shown['revision'], layout(*arguments))))
    elif method == 'GetGroupProperties':
        wanted = arguments[0] or [0] + [number for number, _entry in shown['menu']]
        invocation.return_value(V('(a(ia{sv}))', ([(number, properties(number, arguments[1])) for number in wanted if known(number)],)))
    elif method == 'GetProperty':
        value = properties(arguments[0]).get(arguments[1], DEFAULTS.get(arguments[1])) if known(arguments[0]) else None
        if value is None:
            return refuse('No property %s of menu item %d' % (arguments[1], arguments[0]))
        invocation.return_value(V('(v)', (value,)))
    elif method == 'Event':
        clicked(arguments[0], arguments[1])
        invocation.return_value(None)
    elif method == 'EventGroup':
        for number, event, _data, _time in arguments[0]:
            clicked(number, event)
        invocation.return_value(V('(ai)', ([number for number, _event, _data, _time in arguments[0] if not known(number)],)))
    elif method == 'AboutToShow':
        invocation.return_value(V('(b)', (False,)))
    else:
        invocation.return_value(V('(aiai)', ([], [])))

def menu_property(_bus, _sender, _path, _interface, name):
    return {'Version': V('u', 3), 'TextDirection': V('s', 'ltr'), 'Status': V('s', 'normal'), 'IconThemePath': V('as', [])}[name]

bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
bus.register_object('/StatusNotifierItem', INTERFACES[0], guard(item_call), guard(item_property), None)
bus.register_object('/MenuBar', INTERFACES[1], guard(menu_call), guard(menu_property), None)
name = 'org.kde.StatusNotifierItem-%d-1' % os.getpid()
bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'RequestName', V('(su)', (name, 0)), None, Gio.DBusCallFlags.NONE, -1, None)
watcher = {'seen': False}

def registered(source, result, *_):
    try:
        source.call_finish(result)
    except GLib.Error as error:
        fail('The panel refused the tray icon: %s' % error.message)

def watcher_appeared(_bus, _name, _owner):
    watcher['seen'] = True
    bus.call('org.kde.StatusNotifierWatcher', '/StatusNotifierWatcher', 'org.kde.StatusNotifierWatcher', 'RegisterStatusNotifierItem', V('(s)', (name,)), None, Gio.DBusCallFlags.NONE, -1, None, guard(registered))

def no_watcher():
    if not watcher['seen']:
        fail('No panel shows tray icons: no StatusNotifierWatcher on the session bus; on GNOME, turn on the AppIndicator extension')
    return False

Gio.bus_watch_name_on_connection(bus, 'org.kde.StatusNotifierWatcher', Gio.BusNameWatcherFlags.NONE, guard(watcher_appeared), None)
GLib.timeout_add_seconds(int(sys.argv[1]), guard(no_watcher))

def emit(path, interface, signal, value=None):
    bus.emit_signal(None, path, interface, signal, value)

def number_of(key):
    if key not in numbers:
        numbers[key] = len(numbers) + 1
    return numbers[key]

def show(view):
    icon = 'volant-tray-' + view['icon']
    path = os.path.join(folder, icon + '.png')
    if not os.path.exists(path):
        with open(path, 'wb') as file:
            file.write(base64.b64decode(view['image']))
    if icon != shown['icon']:
        shown['icon'] = icon
        emit('/StatusNotifierItem', ITEM, 'NewIcon')
    if view['tip'] != shown['tip']:
        shown['tip'] = view['tip']
        emit('/StatusNotifierItem', ITEM, 'NewToolTip')
    menu = []
    separators = 0
    for entry in view['menu']:
        if entry.get('separator'):
            separators += 1
            key = 'separator %d' % separators
        else:
            key = 'action ' + entry['id'] if 'id' in entry else 'line ' + entry['label']
        menu.append((number_of(key), entry))
    before = {number: entry_properties(entry) for number, entry in shown['menu']}
    shown['menu'] = menu
    # GNOME's extension keeps the items it has and asks only for their type on a layout update, so a change, such as a checkmark, is sent.
    changed = [(number, properties(number)) for number, _entry in menu if number in before and {key: value.unpack() for key, value in before[number].items()} != {key: value.unpack() for key, value in properties(number).items()}]
    if changed:
        emit('/MenuBar', MENU, 'ItemsPropertiesUpdated', V('(a(ia{sv})a(ias))', (changed, [])))
    shown['revision'] += 1
    emit('/MenuBar', MENU, 'LayoutUpdated', V('(ui)', (shown['revision'], 0)))
    if shown['status'] != 'Active':
        shown['status'] = 'Active'
        emit('/StatusNotifierItem', ITEM, 'NewStatus', V('(s)', ('Active',)))

def confirm(ask):
    dialog = Gtk.MessageDialog(message_type=Gtk.MessageType.WARNING, buttons=Gtk.ButtonsType.NONE, text=ask['text'])
    dialog.set_title(ask['title'])
    dialog.add_button('Cancel', Gtk.ResponseType.CANCEL)
    dialog.add_button(ask['ok'], Gtk.ResponseType.OK).get_style_context().add_class('destructive-action')
    dialog.set_default_response(Gtk.ResponseType.CANCEL)
    dialog.set_keep_above(True)
    def answered(_dialog, response):
        if response == Gtk.ResponseType.OK:
            send({'confirmed': ask['id']})
        dialog.destroy()
    dialog.connect('response', guard(answered))
    # Not run(), whose own loop would hold stdin's lines until the dialog closes.
    dialog.present()

pending = b''

def readable(_source, _condition):
    global pending
    # Reads until stdin is empty, also after a hang-up, so no line is lost.
    data = os.read(0, 65536)
    if data == b'':
        Gtk.main_quit()
        return False
    pending += data
    *lines, pending = pending.split(b'\n')
    for line in lines:
        if line.strip() == b'':
            continue
        message = json.loads(line)
        if message.get('quit'):
            Gtk.main_quit()
            return False
        if 'confirm' in message:
            confirm(message['confirm'])
        else:
            show(message)
    return True

GLib.io_add_watch(0, GLib.PRIORITY_DEFAULT, GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR, guard(readable))
GLib.idle_add(guard(lambda: send({'ready': True})))
Gtk.main()
shutil.rmtree(folder, ignore_errors=True)
`;

/** How long the host waits for a StatusNotifierWatcher before it exits saying no panel shows tray icons. */
export const WATCHER_WAIT_S = 30;

/**
 * The system's Python by its absolute path, which has the distribution's gi where a venv or pyenv python3 on PATH does not; isolated (-I) from
 * PYTHON* variables, unbuffered (-u), the script on its command line, followed by the seconds to wait for a watcher.
 */
export function linuxHost(watcherWait = WATCHER_WAIT_S): HostCommand {
  return { command: '/usr/bin/python3', args: ['-I', '-u', '-c', LINUX_HOST, String(watcherWait)], icons: TRAY_PNGS };
}
