import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Exec } from '@volant/domain/contract/provider';
import type { LogLevel } from '@volant/domain/contract/log';
import type { EnvironmentQueries, EnvironmentRecord } from '../db/environment.js';
import { linuxMachineId } from './machine/linux.js';
import type { MachineIdReader } from './machine/machineId.js';
import { macMachineId } from './machine/macos.js';
import { windowsMachineId } from './machine/windows.js';

export { machineGuid } from './machine/windows.js';
export { platformUuid } from './machine/macos.js';

/** This platform's machine ID reader: Windows' `MachineGuid`, macOS's `IOPlatformUUID`, and elsewhere Linux's machine-id file. */
export function machineIdReader(platform: NodeJS.Platform = process.platform): MachineIdReader {
  return platform === 'win32' ? windowsMachineId : platform === 'darwin' ? macMachineId : linuxMachineId;
}

/** This computer's machine ID (`machineIdReader`); null when it cannot be read. */
export async function readMachineId(exec: Exec, platform: NodeJS.Platform = process.platform, read: (path: string) => Promise<string> = (path) => readFile(path, 'utf8')): Promise<string | null> {
  return machineIdReader(platform)(exec, read);
}

/** A machine ID as the store keeps it: hashed, so the raw ID never leaves the computer's own records. */
export const machineHash = (machineId: string): string => createHash('sha256').update(`volant-environment:${machineId.toLowerCase()}`).digest('hex');

export interface IdentityDeps {
  store: Pick<EnvironmentQueries, 'get' | 'save'>;
  /** This computer's machine ID, or null when it cannot be read. */
  machineId: string | null;
  now: number;
  newId?: () => string;
  log(line: string, level?: LogLevel): void;
}

/**
 * This environment's identity, kept in its store: created the first time, kept on the computer it was created on whatever the computer's name
 * or address, and replaced with a new ID that remembers the old one when the store is opened on another computer, which means the Volant Code
 * folder was copied. A machine ID that cannot be read leaves the identity as it is.
 */
export function environmentIdentity({ store, machineId, now, newId = randomUUID, log }: IdentityDeps): EnvironmentRecord {
  const machine = machineId === null ? null : machineHash(machineId);
  const kept = store.get();
  let record: EnvironmentRecord;

  if (kept === null) {
    record = { id: newId(), machine, createdAt: now, copiedFrom: null };
    log(`environment: created ID ${record.id}`);
  } else if (kept.machine !== null && machine !== null && kept.machine !== machine) {
    record = { id: newId(), machine, createdAt: now, copiedFrom: kept.id };
    log(`environment: this Volant Code folder was copied from environment ${kept.id} on another computer; it is now environment ${record.id}`, 'warn');
  } else {
    record = kept.machine === null && machine !== null ? { ...kept, machine } : kept;
    log(`environment: ${record.id}`);
  }

  if (machine === null) {
    log('environment: the machine ID could not be read, so a copy of this folder on another computer cannot be told apart', 'warn');
  }

  if (record !== kept) {
    store.save(record);
  }

  return record;
}
