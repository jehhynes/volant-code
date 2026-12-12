import type { MachineIdReader } from './machineId.js';

/** The files that hold a Linux computer's machine ID, in the order tried. */
const LINUX_MACHINE_ID = ['/etc/machine-id', '/var/lib/dbus/machine-id'];

/** A Linux machine ID: 32 hexadecimal digits; a file that holds `uninitialized` or anything else holds none. */
const LINUX_ID = /^[0-9a-f]{32}$/i;

/** Linux: the machine-id file, else D-Bus's copy. */
export const linuxMachineId: MachineIdReader = async (_exec, read) => {
  for (const path of LINUX_MACHINE_ID) {
    try {
      const id = (await read(path)).trim();

      if (LINUX_ID.test(id)) {
        return id;
      }
    } catch {
      // The next file, else none.
    }
  }

  return null;
};
