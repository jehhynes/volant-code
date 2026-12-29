#!/usr/bin/env node
// node tools/check-package.mjs <older .tgz> <newer .tgz>: installs the older package with npx into a scratch home, updates it to the newer one
// through the page's own routes from a loopback registry, runs a program in a terminal with the installed native module, and uninstalls it. CI runs it on each system and Node.js version;
// there (CI set) it also turns autostart on, which registers entries of the system's user, so never on a developer's computer.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { isolatedHarnesses } from './isolated-harnesses.mjs';

const [older, newer] = process.argv.slice(2).map((file) => resolve(file));
const versionOf = (file) => /-(\d+\.\d+\.\d+)\.tgz$/.exec(file)[1];
const root = mkdtempSync(join(tmpdir(), 'volant-package-'));
const home = join(root, 'home');
const project = join(root, 'project');
const folder = join(home, '.volant');
const autostart = process.env.CI !== undefined;

/** Ends the check with what went wrong. */
const check = (held, what) => {
  if (!held) throw new Error(what);
  console.log(`ok  ${what}`);
};

/** Runs a program to its end; its output, or an error with it. */
function run(file, args, env, { fails = false } = {}) {
  return new Promise((done, failed) => {
    // npx is npx.cmd on Windows, which only a shell runs; every argument here is a plain path or word.
    const child = spawn(file, args, { cwd: project, env, shell: process.platform === 'win32' && file === 'npx', windowsHide: true });
    let output = '';

    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (chunk) => (output += chunk));
    child.on('error', failed);
    // The server keeps the pipes of the command that started it on no system, so `exit` alone decides.
    child.on('exit', (code) => ((code !== 0) === fails ? done(output) : failed(new Error(`${file} ${args.join(' ')} exited with ${code}:\n${output}`))));
  });
}

function send(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((done, failed) => {
    const sent = request(url, { method, headers }, (response) => {
      let text = '';

      response.setEncoding('utf8').on('data', (chunk) => (text += chunk));
      response.on('end', () => done({ status: response.statusCode, headers: response.headers, text }));
    });

    sent.on('error', failed);
    sent.end(body);
  });
}

async function until(what, test, ms = 60_000) {
  for (const deadline = Date.now() + ms; ; await new Promise((done) => setTimeout(done, 200))) {
    const found = await test();

    if (found) return found;
    if (Date.now() > deadline) throw new Error(`${what} did not happen within ${ms / 1000} s`);
  }
}

/** Signs in through a one-time link and opens a page: posts a page command. */
async function openPage(env) {
  const link = /http:\/\/127\.0\.0\.1:\d+\/page\?t=[0-9a-f]+/.exec(await run(process.execPath, [join(folder, 'server.js'), 'web', `--home=${home}`], env))[0];
  const origin = new URL(link).origin;
  const cookie = String((await send(link)).headers['set-cookie'][0]).split(';')[0];
  const { key, close } = await new Promise((done, failed) => {
    const stream = request(`${origin}/v1/conversation/events?page=1`, { headers: { Cookie: cookie } }, (response) => {
      let text = '';

      response.setEncoding('utf8').on('data', (chunk) => {
        text += chunk;

        const hello = /^data: (.*)$/m.exec(text);

        if (text.includes('\n\n') && hello !== null) done({ key: JSON.parse(hello[1]).key, close: () => stream.destroy() });
      });
    });

    stream.on('error', failed);
    stream.end();
  });

  return {
    close,
    post: async (name, body) => {
      const answer = await send(`${origin}/v1/conversation/${name}`, { method: 'POST', headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ pageKey: key, ...body }) });

      return { status: answer.status, body: JSON.parse(answer.text) };
    },
  };
}

const record = () => (existsSync(join(folder, 'server.json')) ? JSON.parse(readFileSync(join(folder, 'server.json'), 'utf8')) : null);
const bytes = readFileSync(newer);
const registry = createServer((asked, response) => {
  const origin = `http://${asked.headers.host}`;

  response.end(asked.url.endsWith('.tgz') ? bytes : JSON.stringify({ version: versionOf(newer), dist: { tarball: `${origin}/volant-code/-/volant-code-${versionOf(newer)}.tgz`, integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}` } }));
});

mkdirSync(home);
mkdirSync(project);
await new Promise((done) => registry.listen(0, '127.0.0.1', done));

const pathKey = Object.keys(process.env).find((name) => name.toUpperCase() === 'PATH');
// Antigravity's hooks file is the operator's own wherever the home is, so the server must not find it.
const path = process.env[pathKey].split(delimiter).filter((dir) => !['agy', 'agy.exe', 'agy.cmd'].some((name) => existsSync(join(dir, name)))).join(delimiter);
// Linux's user services and macOS's login agents are read from the user's own home, so autostart registers there.
const { HOME, ...isolated } = isolatedHarnesses(home);
const harnesses = autostart || HOME === undefined ? isolated : { ...isolated, HOME };
const env = { ...process.env, [pathKey]: path, ...harnesses, npm_config_cache: join(root, 'npm-cache'), VOLANT_NPM_REGISTRY: `http://127.0.0.1:${registry.address().port}` };
const npx = (file, args, options) => run('npx', ['--yes', `--package=${file}`, 'volant-code', ...args, `--home=${home}`], env, options);
let page = null;
let installed = false;

try {
  installed = true;

  await npx(older, ['setup', '--no-open', '--page-port=0', '--extension-port=0', ...(autostart ? [] : ['--no-autostart'])]);

  check(record()?.version === versionOf(older), `npx installs and starts ${versionOf(older)}`);
  if (autostart) {
    const status = () => run(process.execPath, [join(folder, 'server.js'), 'autostart', `--home=${home}`], env);

    await until('The supervisor', async () => /^Supervisor: .*\(running\)$/m.test(await status()), 20_000).catch(async (error) => { throw new Error(`${error.message}:\n${await status()}`); });
    check(!/Login start: off/.test(await status()), 'autostart is on, and its supervisor runs');
  }

  page = await openPage(env);

  const found = await page.post('page-update-check', {});

  check(found.body.latest === versionOf(newer), `the check finds ${versionOf(newer)}`);

  const before = record();
  const update = await page.post('page-update-install', { version: versionOf(newer) });

  check(update.status === 200, `the update installs: ${JSON.stringify(update.body)}`);
  await until('The restart onto the update', () => record() !== null && record().token !== before.token);
  check(record().version === versionOf(newer), `the server restarted as ${versionOf(newer)}`);
  page.close();

  // The holder's own node-pty: its module for this system, and on macOS the execute bit of its spawn-helper, which a package packed on Windows loses.
  const { build } = JSON.parse(readFileSync(join(folder, 'holder', 'current.json'), 'utf8'));
  const pty = join(folder, 'holder', build, 'node_modules', 'node-pty');
  const typed = await run(process.execPath, ['-e', "const { spawn } = require(process.argv[1]); const one = spawn(process.execPath, ['-p', '6 * 7'], {}); one.onData((text) => process.stdout.write(text)); one.onExit(({ exitCode }) => setTimeout(() => process.exit(exitCode), 200));", pty], env);

  check(typed.includes('42'), 'a program runs in a terminal');

  // Setup over another version, as an update by hand is, ends on the new server, whose link then works.
  await npx(older, ['setup', '--no-open']);
  check(record()?.version === versionOf(older), `setup waits for the restart onto ${versionOf(older)}`);
  await npx(newer, ['setup', '--no-open']);

  const again = await npx(newer, ['setup', '--no-open']);

  check(/already running/.test(again), 'a second setup keeps the server running');
  check(again.includes(`Start at login is ${autostart ? 'on' : 'off'}.`), 'a second setup says whether start at login is on');
  await npx(newer, ['uninstall']);
  installed = false;
  check(!existsSync(join(folder, 'server.js')) && !existsSync(join(folder, 'holder')), 'uninstall removes the program');
  check(existsSync(join(folder, 'volant.db')), 'uninstall keeps the database');
} finally {
  page?.close();
  if (installed) await npx(newer, ['uninstall', '--yes']).catch((error) => console.error(error.message));
  registry.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
}
