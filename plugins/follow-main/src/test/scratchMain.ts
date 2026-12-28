import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest';
import type { BuildSource, PluginPorts } from '@volant/core';
import { Follow } from '../follow.js';

/** The test's own folder. */
export let root: string;
/** Where main is pushed from. */
let author: string;
export let origin: string;
const following: Follow[] = [];

export const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=Alex', '-c', 'user.email=alex@example.com', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** The scratch project's build: a stub installer naming the code it was built from, which copies itself into the home it is given. */
export const BUILD = `
const fs = require('node:fs');
fs.mkdirSync('apps/server/dist/install', { recursive: true });
fs.writeFileSync('apps/server/dist/install/server.js', \`// \${fs.readFileSync('code.txt', 'utf8').trim()}
const home = process.argv.find((one) => one.startsWith('--home=')).slice(7);
require('node:fs').mkdirSync(home + '/.volant', { recursive: true });
require('node:fs').copyFileSync(__filename, home + '/.volant/server.js');
\`);
`;

/** Pushes a commit to main with `files`, answering it. */
export function push(files: Record<string, string>): string {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(author, file, '..'), { recursive: true });
    writeFileSync(join(author, file), text);
  }

  git(author, 'add', '-A');
  git(author, 'commit', '-q', '-m', 'change');
  git(author, 'push', '-q', 'origin', 'main');
  return git(author, 'rev-parse', 'HEAD');
}

const buildOf = (file: string): string | null => (existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 16) : null);

/** A computer that builds from source: its checkout, its home, which is not the default, and the server that runs there. */
export class Machine {
  readonly checkout: string;
  readonly home: string;
  readonly logged: string[] = [];
  /** The operations it ran, and whether the installed build had changed by the end of each. */
  readonly ran: string[] = [];
  /** Every notice it showed, and the one it shows now. */
  readonly notices: (string | null)[] = [];
  readonly heard: Array<(machine: string, data: unknown) => void> = [];
  readonly sent: unknown[] = [];
  peer: Machine | null = null;
  source: BuildSource | null;
  build = 'first';
  follow!: Follow;
  /** Runs inside the tracked operation, before its work. */
  during: () => void = () => {};

  constructor(readonly name: string) {
    this.checkout = join(root, name, 'code');
    this.home = join(root, name, 'home');
    git(root, 'clone', '-q', origin, this.checkout);
    this.source = { checkout: this.checkout, commit: git(this.checkout, 'rev-parse', 'HEAD') };
    this.create();
  }

  get installedFile(): string {
    return join(this.home, '.volant', 'server.js');
  }

  /** The code the installed build was made of, or null. */
  get installed(): string | null {
    return existsSync(this.installedFile) ? readFileSync(this.installedFile, 'utf8').split('\n')[0]!.slice(3) : null;
  }

  get notice(): string | null {
    return this.notices.at(-1) ?? null;
  }

  create(): void {
    this.heard.length = 0;

    const ports: ConstructorParameters<typeof Follow>[0] = {
      environments: {
        send: async (data) => {
          this.sent.push(data);
          this.peer?.heard.forEach((handler) => handler(this.name, data));
          return this.peer === null ? [{ machine: 'laptop', error: 'laptop could not be reached' }] : [{ machine: this.peer.name, error: null }];
        },
        received: (handler) => void this.heard.push(handler),
      },
      log: { info: (text) => this.logged.push(text), warn: (text) => this.logged.push(text), error: (text) => this.logged.push(text) } as PluginPorts['log'],
      notice: (text) => void this.notices.push(text),
      run: async (label, work) => {
        this.ran.push(label);
        this.during();
        return work();
      },
      server: { home: this.home, source: this.source, build: this.build, installedBuild: () => buildOf(this.installedFile) ?? this.build },
    };

    this.follow = new Follow(ports);
    following.push(this.follow);
  }

  /** Restarts onto the installed build, built from the checkout as it is now. */
  async restart(): Promise<void> {
    await this.follow.stop();
    this.build = buildOf(this.installedFile)!;
    this.source = { checkout: this.checkout, commit: git(this.checkout, 'rev-parse', 'HEAD') };
    this.create();
    this.follow.start();
    await this.follow.check();
  }
}

/** Gives each test of the calling file an origin with a first commit on main and an author's clone of it, copied from one made once. */
export function useScratchMain(): void {
  let template: string;
  const paths = (folder: string): void => {
    root = folder;
    origin = join(root, 'origin.git');
    author = join(root, 'author');
  };

  beforeAll(() => {
    paths((template = realpathSync.native(mkdtempSync(join(tmpdir(), 'follow-main-template-')))));
    git(root, 'init', '-q', '--bare', '-b', 'main', origin);
    git(root, 'clone', '-q', origin, author);
    git(author, 'remote', 'set-url', 'origin', '../origin.git');

    // A commit or push starts maintenance in the background, whose lock file in the objects folder can make the copy below fail.
    for (const repository of [origin, author]) {
      git(repository, 'config', 'maintenance.auto', 'false');
    }

    git(author, 'checkout', '-q', '-B', 'main');
    push({
      '.gitignore': 'node_modules\ndist\n',
      '.gitattributes': '* -text\n',
      'package.json': JSON.stringify({ name: 'scratch', version: '1.0.0', private: true, workspaces: ['part'], scripts: { build: 'node build.cjs' } }),
      'part/package.json': JSON.stringify({ name: 'part', version: '1.0.0' }),
      'package-lock.json': JSON.stringify({ name: 'scratch', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'scratch', version: '1.0.0', workspaces: ['part'] }, 'node_modules/part': { resolved: 'part', link: true }, part: { version: '1.0.0' } } }),
      'build.cjs': BUILD,
      'code.txt': 'one',
    });
  });

  beforeEach(() => {
    paths(realpathSync.native(mkdtempSync(join(tmpdir(), 'follow-main-'))));
    cpSync(template, root, { recursive: true });
  });

  afterEach(async () => {
    await Promise.all(following.splice(0).map((one) => one.stop()));
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  afterAll(() => rmSync(template, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
}
