import type { ArchiveLimits, ArchiveRule } from '../../lib/archive.mjs';
import type { ZipEntry } from './zip.mjs';

export interface ArchiveCase {
  name: string;
  entries: ZipEntry[];
  limits?: Partial<ArchiveLimits>;
  /** The rule that refuses it, and the entry it names; none for an archive the contract accepts. */
  rule?: ArchiveRule;
  entry?: string | null;
}

export declare const CASES: readonly ArchiveCase[];
