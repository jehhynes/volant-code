import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { ARG_RULES, argValue, canonicalReport } from '@volant/shared/reports/reportArgs';
import { reportTools } from '@volant/domain/reports/reports';
import type { ArgType } from '@volant/shared/reports/reportArgs';
import type { Registry } from '@volant/shared/registry';
import type { ReportTool } from '@volant/domain/reports/reports';

/** The Windows root that Git Bash puts in front of an argument starting with `/`, or null outside Git Bash. */
export function gitBashRoot(env: NodeJS.ProcessEnv, run: (file: string, args: string[]) => string = runSync): string | null {
  if (env['MSYSTEM'] === undefined) {
    return null;
  }

  try {
    const root = run('cygpath', ['-m', '/']).trim().replace(/\/+$/, '');

    return root === '' ? null : root;
  } catch {
    return null;
  }
}

function runSync(file: string, args: string[]): string {
  return execFileSync(file, args, { encoding: 'utf8', timeout: 5_000, windowsHide: true });
}

/** Undoes Git Bash's rewrite of a slash command such as `/ship-change 16416`. */
function unconverted(value: string, root: string | null): string {
  return root !== null && value.toLowerCase().startsWith(`${root.toLowerCase()}/`) ? value.slice(root.length) : value;
}

function valueOf(argv: readonly string[], name: string): string | null {
  const at = argv.indexOf(`--${name}`);

  if (at !== -1) {
    const value = argv[at + 1];

    return value === undefined || value.startsWith('--') ? null : value;
  }

  const inline = argv.find((argument) => argument.startsWith(`--${name}=`));

  return inline === undefined ? null : inline.slice(name.length + 3);
}

/** The value given with a flag, or `yes` for a switch given without one. */
function flagValue(argv: readonly string[], name: string, type: ArgType): string | null {
  const value = valueOf(argv, name);

  return type === 'switch' && value === null && hasFlag(argv, name) ? 'yes' : value;
}

function hasFlag(argv: readonly string[], name: string): boolean {
  return argv.some((argument) => argument === `--${name}` || argument.startsWith(`--${name}=`));
}


/**
 * A body from `report <kind> <sessionId> …` for a report the server takes at `/report`, by its current name, or null for bad usage. `kind` may be
 * an earlier name, such as `approval`. `root` is the Git Bash root the CLI ran under.
 */
export function reportBody(argv: readonly string[], root: string | null = null, tools: Registry<ReportTool> = reportTools()): Record<string, unknown> | null {
  const kind = argv[0] === undefined ? undefined : canonicalReport(argv[0]);
  const entry = kind === undefined ? undefined : tools.get(kind);

  if (entry === undefined) {
    return null;
  }

  const body = cliBody(entry, argv, root);

  return body === null ? null : { ...body, kind };
}

/** What is wrong with the first flag of `report <kind> <sessionId> …` given a value its argument refuses, such as `--caption takes one word of at most 20 letters.`, or null. */
export function reportProblem(argv: readonly string[], root: string | null = null, tools: Registry<ReportTool> = reportTools()): string | null {
  const entry = argv[0] === undefined ? undefined : tools.get(canonicalReport(argv[0]));

  for (const arg of entry?.args ?? []) {
    if (arg.flag === undefined || !hasFlag(argv, arg.flag)) {
      continue;
    }

    const raw = flagValue(argv, arg.flag, arg.type);

    // A flag given without a value is bad usage, unless the CLI takes it as left out.
    if (raw === null ? arg.bare !== true : argValue(arg.type, cliValue(arg.type, raw, root)) === undefined) {
      return `--${arg.flag} takes ${ARG_RULES[arg.type]}.`;
    }
  }

  return null;
}

/** The value the CLI sends for an argument: a path resolved, a slash command Git Bash rewrote restored. */
function cliValue(type: ArgType, raw: string, root: string | null): string {
  switch (type) {
    case 'path':
    case 'absolute':
      return resolve(raw);
    case 'prompt':
      return unconverted(raw, root);
    default:
      return raw;
  }
}

/**
 * The session ID and the arguments of `report <kind> <sessionId> …`, as the report's arguments declare them, or null for bad usage: a missing
 * argument, a flag given without a value, or a value the server would refuse.
 */
function cliBody(entry: ReportTool, argv: readonly string[], root: string | null): Record<string, unknown> | null {
  const sessionId = argv[1];

  if (!sessionId || sessionId.startsWith('--')) {
    return null;
  }

  const body: Record<string, unknown> = { sessionId };
  let position = 2;

  for (const arg of entry.args) {
    let raw: string | null;

    if (arg.flag === undefined) {
      raw = argv[position] === undefined ? null : arg.rest === true ? argv.slice(position).join(' ') : argv[position]!;
      position += 1;
    } else {
      raw = flagValue(argv, arg.flag, arg.type);

      if (arg.optional === true && (!hasFlag(argv, arg.flag) || (raw === null && arg.bare === true))) {
        body[arg.key] = null;
        continue;
      }
    }

    const value = raw === null || (raw === '' && arg.type !== 'string') ? undefined : argValue(arg.type, cliValue(arg.type, raw, root));

    if (value === undefined) {
      return null;
    }

    body[arg.key] = value;
  }

  return body;
}
