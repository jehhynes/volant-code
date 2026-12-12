import { stat } from 'node:fs/promises';

/** The places New session offers for this computer besides the home folder, such as its drives. */
export type ComputerPlaces = () => Promise<string[]>;

/** Whether a path is a folder that answers; false when it is missing or cannot be read. */
export type IsFolder = (path: string) => Promise<boolean>;

export const isFolder: IsFolder = (path) => stat(path).then((info) => info.isDirectory(), () => false);
