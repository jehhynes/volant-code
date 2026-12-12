import type { Exec } from '@volant/domain/contract/provider';

/** Reads this computer's machine ID with `exec` or `read`; null when it cannot. One implementation per OS (identity.ts picks it). */
export type MachineIdReader = (exec: Exec, read: (path: string) => Promise<string>) => Promise<string | null>;
