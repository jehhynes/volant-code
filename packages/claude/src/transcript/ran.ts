import type { TranscriptFile } from './file.js';

/** How much of a transcript's end is searched for the latest request. */
export const RAN_TAIL_BYTES = 4 * 1024 * 1024;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The model and effort the latest main-chain request in a transcript's last `RAN_TAIL_BYTES` ran on, each null when not there. The effort is an
 * undocumented field of the line.
 */
export function transcriptRan(file: TranscriptFile | null): { model: string | null; effort: string | null } {
  for (const line of [...(file?.tail(RAN_TAIL_BYTES) ?? [])].reverse()) {
    if (!line.text.includes('"usage"')) continue;

    const raw = line.json;

    if (raw === null || raw['type'] !== 'assistant' || raw['isSidechain'] === true || raw['isApiErrorMessage'] === true) continue;

    const message = raw['message'];

    if (isObject(message) && typeof message['model'] === 'string' && message['model'] !== '<synthetic>') {
      return { model: message['model'], effort: typeof raw['effort'] === 'string' ? raw['effort'] : null };
    }
  }

  return { model: null, effort: null };
}
