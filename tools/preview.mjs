// The browser check and npm run preview use the same built server and disposable fixtures.
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isolatedHarnesses } from './isolated-harnesses.mjs';

const repo = resolve(import.meta.dirname, '..');
const bundle = join(repo, 'apps/server/dist/install/server.js');

function configure(root, home, config) {
  mkdirSync(config);
  cpSync(join(repo, 'packages/server/src/plugins/test/fixtures/week-log'), join(home, 'plugins', 'week-log'), { recursive: true });
  cpSync(join(repo, 'tools/preview-tickets'), join(home, 'plugins', 'preview-tickets'), { recursive: true });
  writeFileSync(join(config, 'settings.json'), JSON.stringify({
    projects: { preview: { name: 'Preview' } },
    sources: { sample: { projectKey: 'preview', kind: 'sample' } },
    plugins: {
      'week-log': { path: '~/plugins/week-log', days: 3 },
      'preview-tickets': { path: '~/plugins/preview-tickets' },
    },
    // A missing executable prevents detection on the inherited PATH and writes to the global Antigravity hooks.
    harnesses: { claude: { enabled: false }, codex: { enabled: false }, antigravity: { enabled: false, path: join(root, 'no-agy', 'agy') } },
  }));
}

export async function withPreview(run) {
  const root = mkdtempSync(join(tmpdir(), 'volant-preview-'));
  const home = join(root, 'home');
  const config = join(root, 'config');
  const env = { ...process.env, ...isolatedHarnesses(home) };
  const cli = (command) => spawnSync(process.execPath, [bundle, command, `--home=${home}`], { env, encoding: 'utf8', timeout: 5000 });

  try {
    configure(root, home, config);
    const server = spawn(process.execPath, [bundle, `--home=${home}`, `--config=${config}`, '--page-port=0', '--extension-port=0'], { env, stdio: ['ignore', 'ignore', 'inherit'] });
    const exited = new Promise((done) => server.once('close', done));

    const stop = () => server.kill();

    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    try {
      for (const deadline = Date.now() + 30_000; Date.now() < deadline; await delay(200)) {
        if (server.exitCode !== null || server.signalCode !== null) throw new Error('Preview server stopped during startup.');
        const link = /https?:\/\/\S+/.exec(cli('web').stdout ?? '')?.[0];

        if (link) return await run(link, exited);
      }
      throw new Error('The preview server gave no sign-in link in 30 s.');
    } finally {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      if (server.exitCode === null && server.signalCode === null) {
        const timeout = setTimeout(stop, 5000);
        if (cli('--stop').status !== 0) stop();
        await exited;
        clearTimeout(timeout);
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

if (import.meta.main) {
  await withPreview(async (link, exited) => {
    console.log('Open in a separate browser profile. Turn on Sample tickets in the list header. Press Ctrl+C to stop.');
    console.log(link);
    const code = await exited;
    if (code) process.exitCode = code;
  });
}
