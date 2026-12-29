import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { READY_MESSAGE, startSuccessor } from '../restart.js';
import type { Successor } from '../restart.js';
import { tempHome, until } from '../../test/helpers.js';

let home: string;
let remove: () => void;

beforeEach(() => {
  ({ home, remove } = tempHome());
});

afterEach(() => {
  remove();
});

describe('startSuccessor', () => {
  const script = (body: string): string => {
    const path = join(home, 'successor.cjs');

    writeFileSync(path, body);
    return path;
  };

  it('starts the bundle with this server\'s arguments and --takeover, and resolves once it reports ready', async () => {
    const argsFile = join(home, 'args.json');
    const bundle = script(`require('node:fs').writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2))); process.send(${JSON.stringify(READY_MESSAGE)}, () => process.disconnect()); setTimeout(() => {}, 20000);`);
    const started = await startSuccessor({ execPath: process.execPath, bundle, args: ['--home=x', '--takeover=1'], env: process.env, logPath: join(home, 'server.log') });

    expect('cancel' in started).toBe(true);
    expect(JSON.parse(readFileSync(argsFile, 'utf8'))).toEqual(['--home=x', `--takeover=${process.pid}`]);
    (started as Successor).cancel();
  });

  it("replaces the PATH under the environment's own spelling, and keeps it when none is given", async () => {
    const seen = join(home, 'path.json');
    const bundle = script(`require('node:fs').writeFileSync(${JSON.stringify(seen)}, JSON.stringify(Object.entries(process.env).filter(([name]) => name.toUpperCase() === 'PATH'))); process.send(${JSON.stringify(READY_MESSAGE)}, () => process.disconnect()); setTimeout(() => {}, 20000);`);
    const pathOf = async (path?: string): Promise<unknown> => {
      const started = await startSuccessor({ execPath: process.execPath, bundle, args: [], env: { SystemRoot: process.env['SystemRoot'], Path: 'old' }, path, logPath: join(home, 'server.log') });

      (started as Successor).cancel();
      return JSON.parse(readFileSync(seen, 'utf8'));
    };

    expect(await pathOf('new')).toEqual([['Path', 'new']]);
    expect(await pathOf()).toEqual([['Path', 'old']]);
  });

  it('answers why when the successor exits before it is ready, or does not report in time', async () => {
    const crashing = script("process.stdout.write('broken bundle\\n'); process.exit(3);");
    const log = join(home, 'server.log');

    expect(await startSuccessor({ execPath: process.execPath, bundle: crashing, args: [], env: process.env, logPath: log })).toEqual({ error: 'the new server exited (code 3) before it was ready' });
    await until(() => (readFileSync(log, 'utf8').includes('broken bundle') ? true : null));

    const silent = script('setTimeout(() => {}, 20000);');

    expect(await startSuccessor({ execPath: process.execPath, bundle: silent, args: [], env: process.env, logPath: log, readyMs: 300 })).toEqual({ error: 'the new server did not report ready within 0.3 seconds' });
  });
});
