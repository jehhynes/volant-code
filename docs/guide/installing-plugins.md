# Installing plugins

A plugin adds something to Volant: a place your work comes from, a way to dictate, an app or a gauge on the icon strip. This page covers the plugins that come with Volant and installing others. To make your own, see [Writing a plugin](plugins.md).

> Install only plugins you trust. Nothing restricts them: a plugin runs with your account's access to this computer, and inside Volant's page, with your sign-in, on every device you use.

Install, update, turn on and remove plugins on the page of the computer that runs Volant. On a paired device, such as your phone, you can see them and change their own settings.

## Included plugins

These plugins come with Volant and are updated with it.

| Plugin | What it does | By default |
|---|---|---|
| Browser dictation | Dictates with the browser's own speech recognition. See [Dictation](dictation.md). | On |
| Load meter | Shows each computer's CPU and memory. | On |
| [Speech server](../../plugins/speech-server/README.md) | Dictates through a speech server that you run on your network. | Off |
| [Gemini dictation](../../plugins/gemini-dictation/README.md) | Dictates through Google's Gemini, with your own API key. | Off |
| Zoho Desk | Brings in tickets from Zoho Desk. See [Sources](sources.md#add-a-zoho-desk-source). | Off |
| Follow main | Keeps several computers that build Volant from source on the same version. See [Build from source](build-from-source.md#keep-several-computers-on-main). | Off |
| CLI Proxy API quotas | Shows how much of each subscription's quota is used, from a CLI Proxy API on your computer. | Off |

Turn a plugin on or off with the switch on the plugin's card in Settings › Plugins. The switch applies only to the computer whose page you have open. To set up a plugin that has settings, such as Gemini dictation, press the plugin's name.

For a dictation plugin, also select the plugin under **Dictation** in Settings › Display.

## Have an agent build a plugin

If no plugin reads your ticket service, one of your agents can write a plugin for the service.

1. In Settings › Plugins, open the **⋯** menu and select **Build a plugin…**.
2. Name the service, select the agent and press **Start**. The agent builds the plugin in `~/volant-plugins` on this computer.
3. When the agent asks to add the plugin, first check what the plugin does. A plugin runs with your account's access. Then approve. Then enter the service's key on the plugin's page in Settings, never in the conversation.
4. Check that the tickets the agent finds are yours, then turn the source on with its icon above the list.

Ask the agent to keep the plugin read-only toward your ticket service. The agent publishes the plugin only if you ask.

## Install a listed plugin

The Volant plugin index lists plugins that others have made. You need the GitHub CLI (`gh`), signed in.

1. In Settings › Plugins, open **Browse** and find the plugin.
2. Press the plugin's card to see what the plugin does, who made it and any reports about it.
3. Press **Install…**. Nothing of the plugin has run yet. Check the owner, what the plugin adds, the result of the automated scan and any open reports.
4. Press **Install and turn on**.

A clean scan is not a guarantee: automated scans miss malicious code. A listed plugin with no valid scan cannot be installed.

## Add a plugin that is not listed

For a plugin in a GitHub repository, such as a private one:

1. In Settings › Plugins, open the ⋯ menu beside the search and select **Add from GitHub…**.
2. Type the repository as `owner/name` and press **Add**. Your `gh` must be able to read the repository, and the latest release must be a [plugin release](plugins.md#release).
3. **Browse** now lists the plugin, marked "Added by you". Install the plugin as above. The plugin has not been scanned.

For a plugin in a folder on this computer, such as a plugin you are writing:

1. In the same menu, select **Add plugin folder…**.
2. Type the folder that holds the plugin's `volant-plugin.json` and press **Next**.
3. Check what the plugin adds, press **Add**, then **Save**. Nothing in the folder runs until you save.

## Update a plugin

Volant updates the included plugins together with itself. It never updates a plugin from GitHub automatically. When such a plugin has a newer release, the plugin's card shows **Update to v1.2.0…**.

1. Press **Update to v1.2.0…**, and check the changes the same way as for an install.
2. To update your paired computers too, check **Also update my other environments**. This option updates each paired computer that runs a release of the plugin from the same repository. The page shows the result for each computer.
3. Press **Install and turn on**.

## Turn off or remove a plugin

- **Turn off:** use the card's switch. An included plugin stops at once. For any other plugin, press **Save**. The plugin keeps its settings.
- **Remove:** select **Remove…** in the card's ⋯ menu, then press **Save**. The plugin's settings are also removed. If you added the plugin from a folder, the folder stays. An included plugin can only be turned off.

You cannot turn off Zoho Desk while a Zoho Desk source is on. First turn off or remove the source.

## When a plugin fails

The plugin's card in Settings › Plugins shows the problem.

- **"Update the plugin.":** the plugin does not work with this version of Volant.
- **The plugin's files changed on disk:** the plugin stays off. Select **Reinstall…** in the card's ⋯ menu.
- **"Not installed on this computer":** your settings name a release that is not installed. Press **Install on this computer**.
- **The plugin runs from a development folder:** if your settings also name a release, you can run the release instead. Press **Use release** on the card, or select **Use release** in the card's ⋯ menu.
