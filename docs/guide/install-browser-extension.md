# Browser extension

The optional browser extension for Chrome and Edge connects Volant to the web pages your work is on.

With the extension:

- On a GitHub project board, the extension adds a label to the card of each ticket that Volant lists. Click the label to open the work item. For a ticket in the pool, the label opens the work list.
- A ticket's issue, pull request and other links open as tabs inside its work item, with your browser's sign-in.
- Volant can open in a window of its own, with an icon on your taskbar or dock.

The extension needs Chrome or Edge 145 or later on a computer. Firefox and phones open links the usual way instead.

## Install the extension

Install the extension in the browser you use for Volant. Volant must be open and signed in. On another computer, [pair its browser](devices.md#pair-a-device) first.

Volant calls each computer it runs on an environment. One copy of the extension works on the page of the environment you download the copy from, and on the page of each environment [paired](several-computers.md#pair-two-computers) with that environment. If you use several environments, pair the environments before you download the extension.

1. In Settings › Embedded browser, turn on **Embedded browser tabs** and press **Save**.
2. Under **Get the browser extension**, press **Download**, then extract the zip. Keep the folder: the browser runs the extension from the folder.
3. Open `chrome://extensions`, or `edge://extensions` in Edge, and turn on **Developer mode**.
4. Press **Load unpacked** and select the extracted `volant-extension` folder.

The extension does not update itself. After you update Volant, download the extension again, replace the folder's files and press the extension's reload button in `chrome://extensions`. Repeat these steps after you pair an environment or end a pairing. Until then, your copy will not work on the page of the new environment, and will still trust the environment whose pairing ended.

## Embedded browser tabs

In the list header, open **More actions** (⋯) and select **Open in the extension**. Links open as tabs only in the page that opens, or in an [app window](#an-app-window-with-its-own-icon) made from that page.

- Each work item has a tab for its ticket and for every link attached to the ticket. Click a link to open its tab.
- A tab keeps its place and anything you typed while you look at another tab. When you close a tab, its page ends.
- When you press **Start** on a ticket in the pool, the tabs of the ticket stay open and keep their pages while Volant opens the new work item.
- When you select another work item, the pages in your tabs stay loaded for 30 minutes. If you return to the work item in that time, each page is as you left it. Volant keeps the pages of the 10 work items that you left last.
- The pages of a work item also end when you reload Volant, when you select a work item of another environment, or when you leave a work item that is done. A page that ends does not warn you about unsaved changes.
- Ctrl+click a link, or Cmd+click on a Mac, to open the link outside Volant. Open the link this way where a site's sign-in does not work inside a tab, then reopen the tab.

### The address bar

Each tab has an address bar over its website:

- **Back** and **Forward** move that tab alone. The page loads again, so text you typed into a form on it is lost.
- **Reload** keeps your place on the page. While a page loads, a **Stop** button shows instead.
- Select the address to copy it, or type another address and press Enter to open that address in the tab. Escape restores the first address. An address typed without `https://` or `http://` opens with `https://`, or with `http://` when the address is on this computer, such as `localhost:3000`.
- **Copy link** copies the address of the page shown, and **Open in browser** opens that page outside Volant.
- **More actions** (⋯) has the zoom, which this device keeps for each site. **Back to the link** shows after you leave the page that the tab was opened for.

When a page does not load, the bar shows the reason. "This site does not allow tabs in Volant Code" means that the site does not show inside another page: press **Open in browser**. A sign-in that sends a form to another site can also fail in a tab. Press **Open in browser**, complete the sign-in in the browser tab that opens, then return to Volant and press **Reload**.

If the bar has no **Back** and **Forward**, your copy of the extension is older than Volant: [update the extension](#install-the-extension).

### What the extension may access

The browser asks you to allow access to all sites, because a link can lead to any site. Many sites refuse to show inside another page. For each site you open in a tab, and each site the tab goes on to, such as a sign-in page, the extension removes the headers with which the site refuses to show inside another page, including the site's content security policy. The extension removes the headers only inside Volant's tabs. A site shown inside another site's page keeps its headers. Zoho Desk is the exception: once a work item's tab opens or reaches `desk.zoho.com`, other websites in the same browser may be able to show some Zoho Desk pages inside their own pages. The exception lasts until you leave that work item, even if the tab has left Zoho Desk. The extension does not copy or change your cookies.

## An app window with its own icon

The form that makes the shortcut is in Settings › Embedded browser. Keep the `Volant Code` folder that the form puts in your Downloads: the folder contains the icon. Download a new shortcut if Volant's address, the browser profile or that folder changes.

Make the shortcut in the browser profile that has the extension and is signed in to Volant. If the icon cannot be saved, reload the extension in `chrome://extensions` and accept the access that the extension asks for.

### On Windows

1. Under **Download app shortcut**, select **Windows**, then your browser and its **Profile directory**. The profile directory is the last folder of **Profile Path** on `chrome://version` or `edge://version`, such as `Default`.
2. Press **Download shortcut**, extract the zip and move `Volant Code.lnk` to your desktop.
3. Right-click the shortcut, select **Properties**, select **Unblock** and press **OK**, so that the shortcut shows its icon.
4. Pin the shortcut to the taskbar.

If Windows cannot find the browser, select where the browser is installed under **Browser installation** and download the shortcut again.

### On Linux

This works with Google Chrome on GNOME on Wayland.

1. Under **Download app shortcut**, select **Linux** and enter the **Profile directory**, as on Windows.
2. Press **Download shortcut**, extract the zip and move `volant.desktop` to `~/.local/share/applications`.
3. Open Volant from your apps, then right-click its icon and pin it.

### On macOS

There is no shortcut to download. Use **Open in the extension** instead.

## Troubleshooting

- **A GitHub board shows nothing from Volant:** open Volant in the same browser. If Volant asks for a pairing code, pair the browser.
- **The extension does not answer, or More actions has no Open in the extension:** check that **Embedded browser tabs** is on in the environment whose page you have open, because each environment has its own setting. Then press the extension's reload button in `chrome://extensions` and reload the page. If **Open in the extension** is still missing, your copy of the extension may not include this environment: [download the extension again](#install-the-extension) from this page.
- **A tab says "127.0.0.1 refused to connect":** update Volant, then reload its page with Ctrl+Shift+R.
- **No desktop notifications:** allow notifications in an ordinary Volant page, not in the page the extension opens.
- **The download says there is no browser extension:** run `npx volant-code@latest`.
