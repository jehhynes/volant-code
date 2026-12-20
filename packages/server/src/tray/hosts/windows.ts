import { win32 } from 'node:path';
import type { HostCommand } from '../hosts.js';
import { TRAY_ICOS } from '../icons.js';

/**
 * The Windows tray host, run by Windows PowerShell 5.1, which every Windows 10 and 11 has: a NotifyIcon whose menu, tooltip and icon each line
 * on stdin sets, as JSON. It writes `{"ready":true}` once its message loop runs, `{"click":"open"}` for a left click, `{"menu":"<id>"}` for a menu
 * item and `{"confirmed":"<id>"}` for a confirm's red button, one line each, and exits when stdin closes or a line says `{"quit":true}`. A
 * WinForms timer reads stdin, so every line is handled on the message loop's thread.
 */
export const WINDOWS_HOST = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()
$utf8 = New-Object Text.UTF8Encoding $false
$in = New-Object IO.StreamReader ([Console]::OpenStandardInput(), $utf8)
$out = New-Object IO.StreamWriter ([Console]::OpenStandardOutput(), $utf8)
$out.AutoFlush = $true
function Send($message) { $out.WriteLine((ConvertTo-Json $message -Compress)) }

$notify = New-Object Windows.Forms.NotifyIcon
$notify.ContextMenuStrip = New-Object Windows.Forms.ContextMenuStrip
$notify.add_MouseClick({ param($source, $e) if ($e.Button -eq [Windows.Forms.MouseButtons]::Left) { Send @{ click = 'open' } } })
$icons = @{}

function Show-View($view) {
  if (-not $icons.ContainsKey($view.icon)) {
    $stream = New-Object IO.MemoryStream (, [Convert]::FromBase64String($view.image))
    $icons[$view.icon] = New-Object Drawing.Icon ($stream, [Windows.Forms.SystemInformation]::SmallIconSize)
  }
  $notify.Icon = $icons[$view.icon]
  $notify.Text = $view.tip
  $menu = $notify.ContextMenuStrip
  $menu.Items.Clear()
  foreach ($entry in $view.menu) {
    if ($entry.separator) { [void]$menu.Items.Add((New-Object Windows.Forms.ToolStripSeparator)); continue }
    $item = New-Object Windows.Forms.ToolStripMenuItem ($entry.label.Replace('&', '&&'))
    if ($entry.enabled -eq $false) { $item.Enabled = $false }
    if ($entry.checked) { $item.Checked = $true }
    if ($entry.default) { $item.Font = New-Object Drawing.Font ($item.Font, [Drawing.FontStyle]::Bold) }
    if ($entry.id) {
      $item.Tag = $entry.id
      $item.add_Click({ Send @{ menu = $this.Tag } })
    }
    [void]$menu.Items.Add($item)
  }
  $notify.Visible = $true
}

function Confirm-Action($ask) {
  $form = New-Object Windows.Forms.Form
  $form.Text = $ask.title
  $form.FormBorderStyle = 'FixedDialog'
  $form.MinimizeBox = $false
  $form.MaximizeBox = $false
  $form.StartPosition = 'CenterScreen'
  $form.TopMost = $true
  $form.AutoSize = $true
  $form.AutoSizeMode = 'GrowAndShrink'
  $panel = New-Object Windows.Forms.FlowLayoutPanel
  $panel.FlowDirection = 'TopDown'
  $panel.AutoSize = $true
  $panel.Padding = New-Object Windows.Forms.Padding 12
  $text = New-Object Windows.Forms.Label
  $text.Text = $ask.text
  $text.AutoSize = $true
  $text.MaximumSize = New-Object Drawing.Size (400, 0)
  $text.Margin = New-Object Windows.Forms.Padding (0, 0, 0, 16)
  $buttons = New-Object Windows.Forms.FlowLayoutPanel
  $buttons.FlowDirection = 'RightToLeft'
  $buttons.Size = New-Object Drawing.Size (400, 36)
  $ok = New-Object Windows.Forms.Button
  $ok.Text = $ask.ok
  $ok.AutoSize = $true
  $ok.DialogResult = 'OK'
  $ok.FlatStyle = 'Flat'
  $ok.BackColor = [Drawing.Color]::FromArgb(196, 43, 28)
  $ok.ForeColor = [Drawing.Color]::White
  $cancel = New-Object Windows.Forms.Button
  $cancel.Text = 'Cancel'
  $cancel.AutoSize = $true
  $cancel.DialogResult = 'Cancel'
  $buttons.Controls.AddRange(@($ok, $cancel))
  $panel.Controls.AddRange(@($text, $buttons))
  $form.Controls.Add($panel)
  $form.CancelButton = $cancel
  $form.ActiveControl = $cancel
  $answer = $form.ShowDialog()
  $form.Dispose()
  if ($answer -eq 'OK') { Send @{ confirmed = $ask.id } }
}

function Stop-Host {
  $notify.Visible = $false
  $notify.Dispose()
  [Windows.Forms.Application]::Exit()
}

$script:next = $in.ReadLineAsync()
$timer = New-Object Windows.Forms.Timer
$timer.Interval = 100
$timer.add_Tick({
  try {
    while ($script:next.IsCompleted) {
      $line = $script:next.Result
      if ($null -eq $line) { $timer.Stop(); Stop-Host; return }
      # Read on before handling: a confirm's dialog runs this timer again while it shows.
      $script:next = $in.ReadLineAsync()
      $message = ConvertFrom-Json $line
      if ($message.quit) { $timer.Stop(); Stop-Host; return }
      elseif ($message.confirm) { Confirm-Action $message.confirm }
      else { Show-View $message }
    }
  } catch {
    # Exits with why, which the tray logs, rather than leave WinForms' unhandled-error dialog.
    [Console]::Error.WriteLine($_)
    $notify.Dispose()
    [Environment]::Exit(1)
  }
})
$timer.Start()
Send @{ ready = $true }
[Windows.Forms.Application]::Run()
`;

/** Windows PowerShell from System32 by its absolute path, with the script encoded on its command line, so no file is written and no execution policy applies. */
export function windowsHost(env: NodeJS.ProcessEnv): HostCommand {
  return {
    command: win32.join(env['SystemRoot'] || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    icons: TRAY_ICOS,
    args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Sta', '-WindowStyle', 'Hidden', '-EncodedCommand', Buffer.from(WINDOWS_HOST, 'utf16le').toString('base64')],
  };
}
