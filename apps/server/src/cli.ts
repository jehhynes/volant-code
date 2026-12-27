/** The commands `server.js` runs; any other first word is unknown. */
export const COMMANDS = ['report', 'session', 'holder', 'web', 'restart', 'install', 'setup', 'uninstall', 'start', 'autostart', 'tray', 'config', 'settings', 'source', 'plugin', 'supervise'] as const;

/** The `--name[=value]` flags a serving `server.js` takes. */
export const SERVE_FLAGS = ['home', 'config', 'stop', 'idle-ms', 'wait-ms', 'idle-release-ms', 'extension-port', 'page-port', 'takeover'] as const;

export const USAGE = `Usage: server.js [--home=<dir>] [--config=<dir>] [--stop] [--idle-ms=<ms>] [--wait-ms=<ms>] [--idle-release-ms=<ms>] [--extension-port=<port>] [--page-port=<port>] [--takeover=<pid>]
       server.js <command> [arguments]
       server.js --help | -h | help

With no command, serves in the foreground; --stop stops the running server instead.

Commands:
  report <verb> ...                     Reports from a session to the running server; without arguments it lists the verbs
  session <verb> ...                    Starts and messages sessions from a session; without arguments it lists the verbs
  holder                                Lists or stops held sessions
  web                                   Prints a sign-in link to the web UI
  restart                               Restarts the server onto the installed build
  install                               Installs this build folder's server
  setup                                 Installs this build folder's server, starts it and opens the web UI
  uninstall                             Removes Volant Code, keeping its work items, settings and logs
  start                                 Starts the installed server detached
  autostart                             Sets up starting at login
  tray                                  Runs the tray icon, or turns it on or off
  config                                Shows or sets the config folder
  settings                              Reads, checks or saves a draft of settings.json
  source                                Lists the tickets a source of a settings.json draft reads
  plugin                                Loads the plugins' changed files
  supervise                             Runs the supervisor that restarts a crashed server
`;

export type Invocation =
  | { kind: 'help' }
  | { kind: 'unknown'; option: string }
  | { kind: 'command'; command: (typeof COMMANDS)[number] }
  | { kind: 'serve' };

const isHelp = (argument: string): boolean => argument === '--help' || argument === '-h';

/**
 * Classifies the arguments after `node server.js`. Help is `help`, `--help` or `-h` first, `--help` or `-h` right after a command, or either
 * among the known flags of a serving invocation. Serving takes only the flags in SERVE_FLAGS, so anything else, even beside --help, is unknown and
 * must not start a server.
 */
export function parseInvocation(argv: readonly string[]): Invocation {
  const [first] = argv;

  if (first === 'help' || (first !== undefined && isHelp(first))) {
    return { kind: 'help' };
  }

  const command = COMMANDS.find((name) => name === first);

  if (command !== undefined) {
    return argv[1] !== undefined && isHelp(argv[1]) ? { kind: 'help' } : { kind: 'command', command };
  }

  const unknown = argv.find((argument) => !isHelp(argument) && !(SERVE_FLAGS as readonly string[]).some((name) => argument === `--${name}` || argument.startsWith(`--${name}=`)));

  if (unknown !== undefined) {
    return { kind: 'unknown', option: unknown };
  }

  return argv.some(isHelp) ? { kind: 'help' } : { kind: 'serve' };
}
