import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ExecResult } from '@volant/domain/contract/provider';
import { Store } from '../../db/store.js';
import { migrated } from '../../db/test/migrated.js';
import { environmentIdentity, machineGuid, machineHash, platformUuid, readMachineId } from '../identity.js';

const ids = (...values: string[]) => () => values.shift()!;
const quiet = () => {};

describe('the environment identity', () => {
  it('is created once and kept, with the hashed machine ID, across reopenings on the same computer', () => {
    const dir = mkdtempSync(join(tmpdir(), 'volant-identity-'));
    const path = join(dir, 'volant.db');

    try {
      migrated.write(path);

      const store = Store.open(path);
      const first = environmentIdentity({ store: store.environment, machineId: 'MACHINE-A', now: 10, newId: ids('id-1'), log: quiet });

      store.close();

      const reopened = Store.open(path);
      const again = environmentIdentity({ store: reopened.environment, machineId: 'machine-a', now: 20, newId: ids('id-2'), log: quiet });

      expect(first).toEqual({ id: 'id-1', machine: machineHash('MACHINE-A'), createdAt: 10, copiedFrom: null });
      expect(again).toEqual(first);
      expect(reopened.environment.get()).toEqual(first);
      expect(first.machine).not.toContain('MACHINE-A');
      reopened.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('takes a new ID that remembers the old one when the store is opened on another computer, and logs it', () => {
    const store = migrated.open();
    const lines: string[] = [];

    try {
      environmentIdentity({ store: store.environment, machineId: 'machine-a', now: 10, newId: ids('id-1'), log: quiet });
      const copy = environmentIdentity({ store: store.environment, machineId: 'machine-b', now: 20, newId: ids('id-2'), log: (line) => lines.push(line) });

      expect(copy).toEqual({ id: 'id-2', machine: machineHash('machine-b'), createdAt: 20, copiedFrom: 'id-1' });
      expect(store.environment.get()).toEqual(copy);
      expect(lines.join('\n')).toContain('copied from environment id-1');
    } finally {
      store.close();
    }
  });

  it('keeps its ID while the machine ID cannot be read, and takes the machine ID once it can', () => {
    const store = migrated.open();

    try {
      const unread = environmentIdentity({ store: store.environment, machineId: null, now: 10, newId: ids('id-1'), log: quiet });
      const still = environmentIdentity({ store: store.environment, machineId: null, now: 20, newId: ids('id-2'), log: quiet });
      const read = environmentIdentity({ store: store.environment, machineId: 'machine-a', now: 30, newId: ids('id-3'), log: quiet });

      expect(unread).toEqual({ id: 'id-1', machine: null, createdAt: 10, copiedFrom: null });
      expect(still).toEqual(unread);
      expect(read).toEqual({ ...unread, machine: machineHash('machine-a') });
      expect(environmentIdentity({ store: store.environment, machineId: null, now: 40, newId: ids('id-4'), log: quiet })).toEqual(read);
    } finally {
      store.close();
    }
  });
});

describe('the machine ID', () => {
  const answer = (stdout: string, code = 0): ExecResult => ({ code, stdout, stderr: '', missing: false, timedOut: false });

  it("reads MachineGuid from reg query's answer on Windows", async () => {
    const stdout = '\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Cryptography\r\n    MachineGuid    REG_SZ    3f2a9c1e-5b7d-4e8f-a1b2-c3d4e5f60718\r\n\r\n';
    const calls: string[][] = [];

    await expect(readMachineId(async (file, args) => (calls.push([file, ...args]), answer(stdout)), 'win32')).resolves.toBe('3f2a9c1e-5b7d-4e8f-a1b2-c3d4e5f60718');
    expect(calls).toEqual([['reg', 'query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid']]);
    await expect(readMachineId(async () => answer('', 1), 'win32')).resolves.toBeNull();
    await expect(readMachineId(async () => answer('    MachineGuid    REG_SZ    not-a-guid'), 'win32')).resolves.toBeNull();
    await expect(readMachineId(async () => Promise.reject(new Error('no runner')), 'win32')).resolves.toBeNull();
    expect(machineGuid('ERROR: The system was unable to find the specified registry key or value.')).toBeNull();
  });

  it('reads /etc/machine-id on Linux, else the D-Bus copy, else none', async () => {
    const files = (present: Record<string, string>) => async (path: string) => {
      if (present[path] === undefined) {
        throw new Error('ENOENT');
      }

      return present[path];
    };
    const exec = async (): Promise<ExecResult> => {
      throw new Error('Linux reads a file');
    };

    await expect(readMachineId(exec, 'linux', files({ '/etc/machine-id': '0a1b2c3d4e5f60718293a4b5c6d7e8f9\n' }))).resolves.toBe('0a1b2c3d4e5f60718293a4b5c6d7e8f9');
    await expect(readMachineId(exec, 'linux', files({ '/etc/machine-id': '\n', '/var/lib/dbus/machine-id': 'f9e8d7c6b5a4938271605f4e3d2c1b0a\n' }))).resolves.toBe('f9e8d7c6b5a4938271605f4e3d2c1b0a');
    await expect(readMachineId(exec, 'linux', files({}))).resolves.toBeNull();
    // A machine ID not yet written at boot is none, so the folder is not taken for a copy.
    await expect(readMachineId(exec, 'linux', files({ '/etc/machine-id': 'uninitialized\n', '/var/lib/dbus/machine-id': 'f9e8d7c6b5a4938271605f4e3d2c1b0a\n' }))).resolves.toBe('f9e8d7c6b5a4938271605f4e3d2c1b0a');
    await expect(readMachineId(exec, 'linux', files({ '/etc/machine-id': 'uninitialized\n' }))).resolves.toBeNull();
  });

  it("reads IOPlatformUUID from ioreg's answer on macOS", async () => {
    const stdout = [
      '+-o Mac15,3  <class IOPlatformExpertDevice, id 0x100000202, registered, matched, active, busy 0 (178 ms), retain 39>',
      '    {',
      '      "IOPlatformSerialNumber" = "A1B2C3D4E5"',
      '      "IOPlatformUUID" = "6B6F2C5B-1A2B-5C3D-9E8F-0123456789AB"',
      '      "model" = <"Mac15,3">',
      '    }',
      '',
    ].join('\n');
    const calls: string[][] = [];
    const read = async (): Promise<string> => {
      throw new Error('macOS reads no file');
    };

    await expect(readMachineId(async (file, args) => (calls.push([file, ...args]), answer(stdout)), 'darwin', read)).resolves.toBe('6B6F2C5B-1A2B-5C3D-9E8F-0123456789AB');
    expect(calls).toEqual([['/usr/sbin/ioreg', '-rd1', '-c', 'IOPlatformExpertDevice']]);
    await expect(readMachineId(async () => answer('', 1), 'darwin', read)).resolves.toBeNull();
    await expect(readMachineId(async () => answer('"IOPlatformUUID" = "not-a-uuid"'), 'darwin', read)).resolves.toBeNull();
    await expect(readMachineId(async () => Promise.reject(new Error('no runner')), 'darwin', read)).resolves.toBeNull();
    expect(platformUuid('"IOPlatformSerialNumber" = "A1B2C3D4E5"')).toBeNull();
  });
});
