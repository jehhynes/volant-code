import type { ProcessRow, ProcessSystem, RunFile } from './tree.js';

const TABLE_SCRIPT = [
  '$rows = @(Get-CimInstance Win32_Process -ErrorAction Stop | ForEach-Object {',
  '  ,@($_.ProcessId, $_.ParentProcessId, $(if ($_.CreationDate) { $_.CreationDate.ToFileTimeUtc().ToString() } else { "" }), [int64]$_.WorkingSetSize)',
  '})',
  'ConvertTo-Json -InputObject $rows -Compress',
].join('\n');

/** Every process on Windows, from one CIM query in Windows PowerShell. */
export async function windowsTable(run: RunFile): Promise<ProcessRow[] | { error: string }> {
  const result = await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', TABLE_SCRIPT], 30_000);

  if (result.code !== 0) {
    return { error: result.stderr.trim() || `The process query exited with code ${String(result.code)}.` };
  }

  try {
    const rows: unknown = JSON.parse(result.stdout.trim() || '[]');

    if (!Array.isArray(rows)) {
      return { error: 'The process query returned an unexpected answer.' };
    }

    return rows.flatMap((row: unknown) =>
      Array.isArray(row) && typeof row[0] === 'number' && typeof row[1] === 'number' && typeof row[2] === 'string' && typeof row[3] === 'number'
        ? [{ pid: row[0], ppid: row[1], created: row[2], memoryBytes: row[3] }]
        : [],
    );
  } catch {
    return { error: 'The process query returned output that is not JSON.' };
  }
}

/** Windows' processes: the CIM table, and `taskkill /T /F` for a tree. */
export function windowsProcesses(run: RunFile): ProcessSystem {
  return {
    table: () => windowsTable(run),
    async killTree(pid) {
      const result = await run('taskkill', ['/pid', String(pid), '/T', '/F'], 15_000);

      // 128: no such process.
      return result.code === 0 || result.code === 128 ? null : { error: result.stderr.trim() || result.stdout.trim() || `taskkill exited with code ${String(result.code)}.` };
    },
  };
}
