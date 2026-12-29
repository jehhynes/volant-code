import { BROWSER_EXTENSION_ID } from '@volant/shared/folders/serverRecord';
import { APP_SHORTCUT } from '@volant/shared/routes/pageRoutes';
import { useEffect, useRef, useState } from 'preact/hooks';
import { t } from '../language/pageTexts.js';
import { showWorking } from '../shell/working.js';

/** Asks the extension to save Volant Code's icon in Downloads: the ICO a Windows shortcut takes, or the PNG a Linux launcher takes. */
export async function shortcutIcon(format: 'ico' | 'png' = 'ico'): Promise<{ icon?: string; error?: string } | null> {
  const runtime = (globalThis as { chrome?: { runtime?: { sendMessage?(id: string, message: unknown, callback: (answer: { icon?: string; error?: string } | null) => void): void; lastError?: unknown } } }).chrome?.runtime;
  if (runtime?.sendMessage === undefined) return null;
  return new Promise((resolve) => runtime.sendMessage!(BROWSER_EXTENSION_ID, { type: 'iframe-shortcut', format }, (answer) => resolve(runtime.lastError === undefined ? answer : null)));
}

export function AppShortcut({ prepare = shortcutIcon, save = (url: string) => {
  const link = document.createElement('a'); link.href = url; link.download = APP_SHORTCUT.filename; document.body.append(link); link.click(); link.remove();
} }: { prepare?: typeof shortcutIcon; save?: (url: string) => void } = {}) {
  const active = useRef(true);
  useEffect(() => () => { active.current = false; }, []);
  const [system, setSystem] = useState(/Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent) ? 'linux' : 'windows');
  const linux = system === 'linux';
  const [browser, setBrowser] = useState(/Edg\//.test(navigator.userAgent) ? 'edge' : 'chrome');
  const [profile, setProfile] = useState('Default'); // not UI text: the browser's own folder name
  const [installation, setInstallation] = useState('standard');
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  // Chrome keeps a Linux profile directory's dots in its app ID.
  const valid = linux ? /^(?!\.\.?$)[A-Za-z0-9_ .-]{1,80}$/.test(profile) : /^[A-Za-z0-9_ -]{1,80}$/.test(profile);
  const download = async (): Promise<void> => {
    setBusy(true); setError(null); setSaved(false);
    try {
      const answer = await prepare(linux ? 'png' : 'ico');
      if (!active.current) return;
      if (!answer?.icon) throw new Error(answer?.error ?? t('list.shortcut.noExtension.error'));
      save(`${APP_SHORTCUT.path}?${new URLSearchParams(linux ? { system, browser: 'chrome', profile, icon: answer.icon } : { browser, profile, installation, icon: answer.icon })}`);
      setSaved(true);
    } catch (failure) { if (active.current) setError(failure instanceof Error ? failure.message : t('list.shortcut.failed.error')); }
    finally { if (active.current) setBusy(false); }
  };
  return (
    <div class="settings-browser-block" data-key="settings-shortcut">
      <div class="settings-caption">
        <span class="settings-label">{t('list.shortcut.page.label')}</span>
        <p class="settings-help">{t('list.shortcut.page.help')}</p>
      </div>
      <div class="settings-shortcut-fields">
        <label class="dialog-field"><span class="dialog-label">{t('list.shortcut.system.label')}</span><select class="dialog-select" value={system} disabled={busy} onChange={(event) => setSystem(event.currentTarget.value)}><option value="windows">{t('app.machineIcon.windows.label')}</option><option value="linux">{t('app.machineIcon.linux.label')}</option></select></label>
        {linux ? null : <label class="dialog-field"><span class="dialog-label">{t('list.shortcut.browser.label')}</span><select class="dialog-select" value={browser} disabled={busy} onChange={(event) => setBrowser(event.currentTarget.value)}><option value="chrome">{t('list.shortcut.chrome.label')}</option><option value="edge">{t('list.shortcut.edge.label')}</option></select></label>}
        <label class="dialog-field"><span class="dialog-label">{t('list.shortcut.profile.label')}</span><input class="dialog-select" value={profile} disabled={busy} maxLength={80} placeholder={t('list.shortcut.profile.placeholder')} onInput={(event) => setProfile(event.currentTarget.value)} />
          <span class="dialog-note">{t(linux ? 'list.shortcut.profileLinux.help' : 'list.shortcut.profile.help')}</span>
        </label>
        {linux ? <p class="settings-help">{t('list.shortcut.linux.note')}</p> : <div class="dialog-field more-options">
          <button type="button" class="more-options-toggle" aria-expanded={more} onClick={() => setMore(!more)}><span class={`codicon codicon-chevron-${more ? 'down' : 'right'}`} aria-hidden="true"></span><span>{t('list.shortcut.installation.label')}</span></button>
          {more ? <label class="dialog-field"><span class="dialog-label">{t('list.shortcut.location.label')}</span><select class="dialog-select" value={installation} disabled={busy} onChange={(event) => setInstallation(event.currentTarget.value)}><option value="standard">{t('list.shortcut.standard.label')}</option><option value="user">{t('list.shortcut.user.label')}</option><option value="program-files">{t('list.shortcut.programFiles.label')}</option><option value="program-files-x86">{t('list.shortcut.programFilesX86.label')}</option></select></label> : null}
        </div>}
      </div>
      {!valid ? <p class="dialog-error" role="alert">{t('list.shortcut.badProfile.error')}</p> : null}
      {error ? <p class="dialog-error" role="alert">{error}</p> : null}
      {linux
        ? <ol class="settings-help extension-steps"><li>{t('list.shortcut.linuxExtract.note')}</li><li>{t('list.shortcut.linuxKeep.note')}</li><li>{t('list.shortcut.linuxPin.note')}</li></ol>
        : <ol class="settings-help extension-steps"><li>{t('list.shortcut.extract.note')}</li><li>{t('list.shortcut.unblock.note')}</li><li>{t('list.shortcut.linuxKeep.note')}</li><li>{t('list.shortcut.pin.note')}</li></ol>}
      <div class="settings-browser-actions">
        <button type="button" class="dialog-button primary" disabled={!valid || busy} onClick={(event) => showWorking(event.currentTarget, download)}>{t('list.shortcut.download.label')}</button>
      </div>
      {saved ? <p class="settings-help" role="status">{t('list.shortcut.started.status')}</p> : null}
    </div>
  );
}
