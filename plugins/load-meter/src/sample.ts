// One reading of a machine, which the server module sends to each page as the plugin's event.

/** CPU in use, in percent; RAM in use and in all; Volant Code's own memory: the server, the terminal host (null before it was read) and its sessions. */
export interface LoadSample {
  cpu: number;
  memUsed: number;
  memTotal: number;
  server: number;
  holder: number | null;
  sessions: number;
  sessionCount: number;
}

const NUMBERS = ['cpu', 'memUsed', 'memTotal', 'server', 'sessions', 'sessionCount'] as const;

/** `data` as a reading, or null for anything else, such as an event of a later build. */
export function sampleOf(data: unknown): LoadSample | null {
  if (typeof data !== 'object' || data === null) return null;

  const value = data as Record<string, unknown>;

  return NUMBERS.every((key) => typeof value[key] === 'number' && Number.isFinite(value[key])) && (value['holder'] === null || typeof value['holder'] === 'number') ? (value as unknown as LoadSample) : null;
}
