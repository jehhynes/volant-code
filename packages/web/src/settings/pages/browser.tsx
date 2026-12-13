import { EXTENSION_DOWNLOAD } from '@volant/shared/routes/pageRoutes';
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
          label="Get the browser extension"
          help={
            remote
              ? 'The extension shows Volant Code on GitHub project boards and lets the Browser tab open signed-in pages. This copy reaches Volant Code through this page, signed in as this browser is, so load it in this browser.'
              : 'The extension shows Volant Code on GitHub project boards and lets the Browser tab open signed-in pages. This copy reaches Volant Code on this computer.'
          }
        />
        <ol class="settings-help extension-steps">
          <li>Download the extension and extract the zip.</li>
          <li>
            Open <code>chrome://extensions</code> in Chrome or <code>edge://extensions</code> in Edge, and turn on Developer mode.
          </li>
          <li>
            Select Load unpacked and choose the extracted <code>volant-extension</code> folder.
          </li>
        </ol>
        <div class="settings-browser-actions">
          <a class="dialog-button primary" href={EXTENSION_DOWNLOAD.path} download={EXTENSION_DOWNLOAD.filename}>
            Download
          </a>
        </div>
      </div>
      <AppShortcut />
    </>
  );
}
