import type { MachineIdReader } from './machineId.js';

/** `ioreg`'s answer for `IOPlatformUUID`, or null when it holds no UUID. */
export function platformUuid(stdout: string): string | null {
  return /"IOPlatformUUID"\s*=\s*"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/i.exec(stdout)?.[1] ?? null;
}

/** macOS: the hardware's `IOPlatformUUID` from `ioreg -rd1 -c IOPlatformExpertDevice`. */
export const macMachineId: MachineIdReader = async (exec) => {
  try {
    const result = await exec('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], { timeoutMs: 10_000 });

    return result.code === 0 ? platformUuid(result.stdout) : null;
  } catch {
    return null;
  }
};
