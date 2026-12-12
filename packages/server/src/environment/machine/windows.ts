import type { MachineIdReader } from './machineId.js';

/** `reg query`'s answer for `MachineGuid`, or null when it holds no GUID. */
export function machineGuid(stdout: string): string | null {
  return /^\s*MachineGuid\s+REG_SZ\s+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s*$/im.exec(stdout)?.[1] ?? null;
}

/** Windows: `MachineGuid` under HKLM\SOFTWARE\Microsoft\Cryptography. */
export const windowsMachineId: MachineIdReader = async (exec) => {
  try {
    const result = await exec('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], { timeoutMs: 10_000 });

    return result.code === 0 ? machineGuid(result.stdout) : null;
  } catch {
    return null;
  }
};
