import { EXTENSION_DOWNLOAD } from '@volant/shared/routes/pageRoutes';
import { t } from '../../language/pageTexts.js';
import { RichText } from '../../language/richText.js';
import { AppShortcut } from '../../list/appShortcut.js';
import { Caption } from '../fieldRows.js';
import { getAt } from '../fields.js';
import type { EditorState } from '../settingsModel.js';

/**
 * Browser extension download and app shortcut form, shown on Embedded browser only when Embedded browser tabs
 * (`web.iframeBrowser`) is enabled. Adapts extension copy for remote/paired devices.
 */
export function BrowserBlock({ state, local }: { state: EditorState; local: boolean }) {
  if (getAt(state.value, 'web.iframeBrowser') !== true) {
    return null;
  }

  const remote = !local;

  return (
    <>
      <div class="settings-browser-block" data-key="settings-extension">
        <Caption
          id="settings-extension"
          label={t('settings.extension.label')}
          help={
            remote
              ? t('settings.extension.remote.help')
              : t('settings.extension.local.help')
          }
        />
        <ol class="settings-help extension-steps">
          <li>{t('settings.extension.unzip.note')}</li>
          <li>
            <RichText text={t('settings.extension.developerMode.note')} />
          </li>
          <li>
            <RichText text={t('settings.extension.loadUnpacked.note')} />
          </li>
        </ol>
        <div class="settings-browser-actions">
          <a class="dialog-button primary" href={EXTENSION_DOWNLOAD.path} download={EXTENSION_DOWNLOAD.filename}>
            {t('common.download.label')}
          </a>
        </div>
      </div>
      <AppShortcut />
    </>
  );
}
