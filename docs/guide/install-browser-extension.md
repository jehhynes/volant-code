# Browser extension

The browser extension is optional. With it:

- Cards on a GitHub project board show their work item in Volant Code, and open it.
- A ticket's issue, pull request and other links open as tabs inside its work item, with your browser's sign-in.
- Volant Code can open in a window of its own, with an icon on your taskbar or dock.

It needs Chrome or Edge 145 or later on a computer. Firefox and phones open links the usual way instead.

## Install it

Do this in the browser you use Volant Code in, with Volant Code open and signed in. On another computer, [pair its browser](devices.md#pair-a-device) first.

One copy works with every computer you have [paired](several-computers.md#pair-two-computers) with the one you download it from. If you use several, pair them before you download it.

1. In Settings › Embedded browser, turn on **Embedded browser tabs** and select **Save**.
2. Under Get the browser extension, select **Download**, then extract the zip. Keep the folder: the browser runs the extension from it.
3. Open `chrome://extensions`, or `edge://extensions` in Edge, and turn on **Developer mode**.
4. Select **Load unpacked** and choose the extracted `volant-extension` folder.

The extension does not update itself. After you update Volant Code, download it again, replace the folder's files and press the extension's reload button in `chrome://extensions`. Do the same after you pair or forget a computer: until then, your copy leaves out the new one and still trusts the forgotten one.

## Embedded browser tabs

In the list header, open **More actions** (⋯) and choose **Open in the extension**. Links open as tabs only in the page this opens, or in an [app window](#an-app-window-with-its-own-icon) made from it.

- Each work item has a tab for its ticket and for every link attached to the ticket. Select a link to open its tab.
- A tab keeps its place and anything you typed while you look at another. Closing it, or choosing another work item, ends it.
- Ctrl+click a link, or Cmd+click on a Mac, to open it outside Volant Code. Use this where a site's sign-in does not work inside a tab, then reopen the tab.

### The address bar

Each tab has an address bar over its website:

- **Back** and **Forward** move that tab alone. The page loads again, so text you typed into a form on it is lost.
- **Reload** keeps your place on the page. While a page loads, the button is **Stop**.
- Select the address to copy it, or type another and press Enter to open it in the tab. Escape restores the address. An address typed without `https://` or `http://` opens with `https://`, or with `http://` when it is on this computer, such as `localhost:3000`.
- **Copy link** copies the address of the page shown, and **Open in browser** opens that page outside Volant Code.
- **More actions** (⋯) has the zoom, which this device keeps for each site, and **Back to the link** once you left the page the tab was opened for.

When a page does not load, the bar says why. "Refused here" means that the site does not show inside another page: select **Open in browser**.

If the bar has no **Back** and **Forward**, your copy of the extension is older than Volant Code: [update it](#install-it).

### What the extension may access

The browser asks you to allow access to all sites, because a link can lead to any site. Many sites refuse to show inside another page. For the sites whose tabs you open or whose addresses you type, and only there, the extension removes the headers that refuse it, including the site's content security policy. It does not copy or change your cookies.

## An app window with its own icon

The form that makes the shortcut is in Settings › Embedded browser. Keep the `Volant Code` folder that it puts in your Downloads: it holds the icon. Download a new shortcut if Volant Code's address, the browser profile or that folder changes.

Make it in the browser profile that has the extension and is signed in to Volant Code. If the icon cannot be saved, reload the extension in `chrome://extensions` and accept the access it asks for.

### On Windows

1. Under Download app shortcut, choose Windows, then your browser and its **Profile directory**. That is the last folder of Profile Path on `chrome://version` or `edge://version`, such as `Default`.
2. Select **Download shortcut**, extract the zip and move `Volant Code.lnk` to your desktop.
3. Right-click the shortcut, choose **Properties**, select **Unblock** and choose **OK**, so that it shows its icon.
4. Pin the shortcut to the taskbar.

If Windows cannot find the browser, choose where it is installed under **Browser installation** and download the shortcut again.

### On Linux

This works with Google Chrome on GNOME on Wayland.

1. Under Download app shortcut, choose Linux and enter the **Profile directory**, as on Windows.
2. Select **Download shortcut**, extract the zip and move `volant.desktop` to `~/.local/share/applications`.
3. Open Volant Code from your apps, then right-click its icon and pin it.

### On macOS

There is no shortcut to download. Use **Open in the extension** instead.

## Troubleshooting

- **A GitHub board shows nothing from Volant Code:** open Volant Code in the same browser. If it asks for a pairing code, pair the browser.
- **The extension does not answer, or More actions has no Open in the extension:** check that **Embedded browser tabs** is on at the address you have open, since each computer has its own setting. Then press the extension's reload button in `chrome://extensions` and reload the page. If the item is still missing, you downloaded the extension before you paired this computer, or from one that is not paired with it: [download it again](#install-it).
- **A tab says "127.0.0.1 refused to connect":** update Volant Code, then reload its page with Ctrl+Shift+R.
- **No desktop notifications:** allow them in an ordinary Volant Code page, not the one the extension opens.
- **The download says there is no browser extension:** run `npx volant-code@latest`.
