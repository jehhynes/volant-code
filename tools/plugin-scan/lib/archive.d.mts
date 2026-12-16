export interface ArchiveLimits {
  zipBytes: number;
  entries: number;
  outputBytes: number;
}

export declare const LIMITS: Readonly<ArchiveLimits>;
export declare const MANIFEST: 'volant-plugin.json';

export type ArchiveRule =
  | 'size'
  | 'entries'
  | 'output'
  | 'format'
  | 'encrypted'
  | 'method'
  | 'link'
  | 'special'
  | 'path-absolute'
  | 'path-character'
  | 'path-component'
  | 'reserved-name'
  | 'duplicate'
  | 'case-collision'
  | 'prefix-conflict'
  | 'manifest';

export declare class ArchiveError extends Error {
  readonly rule: ArchiveRule;
  readonly entry: string | null;
  constructor(rule: ArchiveRule, entry: string | null, message: string);
}

export declare function readArchive(zip: Buffer, limits?: Partial<ArchiveLimits>): { entries: { path: string; dir: boolean; data: Buffer | null }[]; manifest: Record<string, unknown> };

export declare function extractArchive(file: string, folder: string, limits?: Partial<ArchiveLimits>): { manifest: Record<string, unknown>; files: { path: string; size: number }[] };
