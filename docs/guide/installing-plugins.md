# Installing plugins

A plugin adds something to Volant Code: a place your work comes from, a way to dictate, an app or a gauge on the icon strip. This page covers the plugins that come with Volant Code and installing others. To make your own, see [Writing a plugin](plugins.md).

> Install only plugins you trust. Nothing restricts them: a plugin runs with your account's access to this computer, and inside Volant Code's page, with your sign-in, on every device you use.

Install, update, turn on and remove plugins on the page of the computer that runs Volant Code. On a paired device, such as your phone, you can see them and change their own settings.

## Included plugins

These come with Volant Code and update with it.

| Plugin | What it does | By default |
|---|---|---|
| Browser dictation | Dictates with the browser's own speech recognition. See [Dictation](dictation.md). | On |
| Load meter | Shows each computer's CPU and memory. | On |
| [Speech server](../../plugins/speech-server/README.md) | Dictates through a speech server that you run on your network. | Off |
| [Gemini dictation](../../plugins/gemini-dictation/README.md) | Dictates through Google's Gemini, with your own API key. | Off |
| Zoho Desk | Brings in tickets from Zoho Desk. See [Sources](sources.md#add-a-zoho-desk-source). | Off |
| Follow main | Keeps several computers that build Volant Code from source on the same version. See [Build from source](build-from-source.md#keep-several-computers-on-main). | Off |
| CLI Proxy API quotas | Shows how much quota is left on a CLI Proxy API on your computer. | Off |

Turn one on or off with the switch on its card in Settings › Plugins. The switch covers that computer only. To set up a plugin that has settings, such as Gemini dictation, select its name.

A dictation plugin also has to be chosen: in Settings › Display, under **Dictation**.

## Have an agent build one

If no plugin reads your ticket service, one of your agents can write one that does.

1. In Settings › Plugins, open the **⋯** menu and select **Build a plugin…**.
2. Name the service, choose the agent and press **Start**. The agent builds the plugin in `~/volant-plugins` on this computer.
3. When it asks, approve adding the plugin. Then enter the service's key on the plugin's page in Settings, never in the conversation.
4. Check that the tickets it finds are yours, then turn the source on with its icon above the list.

The plugin only reads tickets, and stays on your computer unless you ask to publish it.

## Install a listed plugin

The Volant Code plugin index lists plugins that others have made. You need the GitHub CLI (`gh`), signed in.

1. In Settings › Plugins, select **Browse** and find the plugin.
2. Select its card to see what it is, who made it and any reports about it.
3. Select **Install…**. Nothing of the plugin has run yet. Check the owner, what the plugin adds, the result of its automated scan and any open reports.
4. Select **Install and turn on**.

A clean scan is not a guarantee: automated scans miss malicious code. A listed plugin with no valid scan cannot be installed.

## Add a plugin that is not listed

For a plugin in a GitHub repository, such as a private one:

1. In Settings › Plugins, open the ⋯ menu beside the search and choose **Add from GitHub…**.
2. Type the repository as `owner/name` and select **Add**. Your `gh` must be able to read it, and its latest release must be a [plugin release](plugins.md#release).
3. Browse now lists it, marked "Added by you". Install it as above. It has not been scanned.

For a plugin in a folder on this computer, such as one you are writing:

1. In the same menu, choose **Add plugin folder…**.
2. Type the folder that holds its `volant-plugin.json` and select **Next**.
3. Check what it adds, select **Add**, then **Save**. Nothing in the folder runs until you save.

## Update a plugin

Plugins never update by themselves. A plugin with a newer release shows **Update to v1.2.0…** on its card.

1. Select it, and check the changes the same way as for an install.
2. To update your paired computers too, check **Also update my other environments**. It covers those that run a release of the plugin from the same repository, and the result says what happened on each.
3. Select **Install and turn on**.

## Turn off or remove a plugin

- **Turn off:** use the card's switch. An included plugin stops at once; for any other, select **Save**. The plugin keeps its settings.
- **Remove:** choose **Remove…** in the card's ⋯ menu, then select **Save**. Its settings go with it. A plugin added from a folder keeps its folder. An included plugin can only be turned off.

Turning off Zoho Desk while a Zoho Desk source is on is refused: turn the source off or remove it first.

## When a plugin fails

Its card in Settings › Plugins says what went wrong.

- **"Update the plugin.":** it does not fit this version of Volant Code.
- **Its files changed on disk:** it stays off. Choose **Reinstall…** in the card's ⋯ menu.
- **"Not installed here":** your settings name it, but this computer does not have it. Select **Install here**.
