import { win32 } from 'node:path';
import type { ShowAlerts, SystemAlert } from '../systemAlerts.js';

/** The app ID the Windows toasts show as, registered under HKCU so Windows shows them as Volant Code's without a Start menu shortcut. */
export const TOAST_APP_ID = 'VolantCode';
/** The name Windows shows on the toasts; an app ID cannot hold a space. */
export const TOAST_APP_NAME = 'Volant Code';

const xml = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/** A Windows toast: the title, then the reason; a click opens the URL with its protocol's handler, the default browser, with no process to answer it. */
export function toastXml(alert: SystemAlert, sound: boolean): string {
  return (
    `<toast activationType="protocol" launch="${xml(alert.url)}"><visual><binding template="ToastGeneric"><text>${xml(alert.title)}</text><text>${xml(alert.reason)}</text></binding></visual>` +
    `${sound ? '' : '<audio silent="true"/>'}</toast>`
  );
}

/**
 * The Windows PowerShell script that shows toasts through WinRT's ToastNotificationManager, which PowerShell 7 cannot load. It holds no alert
 * text: it reads the toasts from standard input as base64 UTF-8 JSON (`toastInput`), so no title is ever parsed as PowerShell, and no number of
 * alerts reaches the command line's length limit. Each toast is tagged by its work item, so a later alert for it replaces the one still shown.
 */
export const TOAST_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  `$key = 'HKCU:\\Software\\Classes\\AppUserModelId\\${TOAST_APP_ID}'`,
  `if (-not (Test-Path $key)) { New-Item -Path $key -Force | Out-Null; Set-ItemProperty -Path $key -Name DisplayName -Value '${TOAST_APP_NAME}' }`,
  '$toasts = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())) | ConvertFrom-Json',
  '[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]',
  '[void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom, ContentType = WindowsRuntime]',
  `$notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('${TOAST_APP_ID}')`,
  'foreach ($one in @($toasts)) {',
  '  $document = New-Object Windows.Data.Xml.Dom.XmlDocument',
  '  $document.LoadXml([string]$one.xml)',
  '  $toast = New-Object Windows.UI.Notifications.ToastNotification $document',
  '  $toast.Tag = [string]$one.tag',
  "  $toast.Group = 'needs'",
  '  $notifier.Show($toast)',
  '}',
].join('\n');

/** The toasts `TOAST_SCRIPT` reads: each one's XML and tag, as base64 UTF-8 JSON, which survives any console code page. */
export function toastInput(alerts: readonly SystemAlert[], sound: boolean): string {
  return Buffer.from(JSON.stringify(alerts.map((alert) => ({ xml: toastXml(alert, sound), tag: `w${alert.workItemId}` }))), 'utf8').toString('base64');
}

/** Windows: one run of Windows PowerShell's WinRT toast script for all the alerts. */
export const windowsAlerts: ShowAlerts = (alerts, sound, { run, env, clean, failed }) => {
  const powershell = win32.join(env['SystemRoot'] ?? env['SYSTEMROOT'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const encoded = Buffer.from(TOAST_SCRIPT, 'utf16le').toString('base64');

  void run(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], clean, toastInput(alerts, sound)).then((result) => result.code === 0 || failed('toast')(result), failed('toast'));
};
