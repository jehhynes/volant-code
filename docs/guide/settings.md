# Settings

Open Settings with the gear icon. Most changes apply only after you press **Save**. To remove unsaved changes, press **Discard**. A project's **Auto-start** and changes to devices and environments apply at once.

## Find a setting

**This environment** is the computer whose page you have open.

- **General:** the environment's name and icon, version and [updates](update-and-uninstall.md), and [Connect your process](getting-started.md#let-an-agent-connect-your-process).
- **Devices:** [phones and other devices](devices.md), and [other computers](several-computers.md).
- **Advanced:** where the settings file is.

**The project** is the project selected in the picker.

- **General:** the project's name and color, and whether Volant can start the project's work automatically.
- **Repositories:** the code that the project's agents work on.
- **Sources:** where the project's [tickets](sources.md) come from.
- **Playbooks:** [how agents do each kind of work](playbooks.md).
- **Schedules:** [work that runs at set times](starting-work.md#schedules).

**All projects**

- **Sessions:** how many sessions run at the same time, and whether Volant can start work automatically.
- **Models and harnesses:** your agents, and the model each one uses.
- **Triage:** how [tickets are matched to playbooks](playbooks.md#how-triage-chooses-a-playbook).
- **Plugins:** [adding to Volant](installing-plugins.md).

**App**

- **Display:** how conversations look, and [dictation](dictation.md).
- **Appearance:** colors, themes and background images.
- **Embedded browser:** [links as tabs inside a work item](install-browser-extension.md#embedded-browser-tabs).

A paired device does not show some of these pages. Open the missing pages on the computer that runs Volant.

## Projects and repositories

A project keeps work that belongs together: its repositories, sources, playbooks and schedules.

1. In the project picker, select **New project…**.
2. Type a **Key**, such as `my-app`, in lowercase letters, digits and hyphens, and press **Create**.
3. Open **Repositories** and press **Add repository**.
4. Fill in the **Name** as GitHub has it, such as `my-org/my-app`, and the **Folder** where you cloned the repository.
5. Press **Save**.

Changes are compared with the repository's default branch. To use another branch, set **Base**, such as `origin/develop`.

**Command folder** adds [your own slash commands](conversations.md#use-a-slash-command) to a repository's sessions. The same field on the project's **General** page adds the commands to every session of the project. Set both fields on the computer that runs Volant, not on a paired device.

**Remove project…** removes the project from Volant's settings. Your repositories stay.

## Models and harnesses

A harness is an agent's program: Claude Code, Codex or Antigravity. **Default model and harness** is what sessions use unless the playbook or you set another model or harness.

Each agent has a card:

- The **status** shows whether the agent is ready. If not, the card shows the command that installs the agent, updates the agent or signs you in. After you run the command, press **Refresh**.
- **On** makes the agent available for new work. If you do not use the agent, turn **On** off.
- **Default model** is the model and effort that the agent's sessions use.
- **Permission mode** is [how often the agent asks you](questions-and-permissions.md#decide-how-often-an-agent-asks). Claude Code and Codex start in **Auto**, and Antigravity in **Accept edits**.
- **Mode**, for Claude Code and Antigravity: a terminal session has a live [Console](conversations.md#console); a structured session does not.
- **Models** sets which models you are offered. **Show older generations** lists the older ones.

To be offered the highest effort levels, turn on **Show extreme effort levels** at the top.

## Sessions

| Field | settings.json key | What it does |
|---|---|---|
| Session concurrency | `sessions.concurrency` | The number of session slots, from 1 to 10. Volant starts queued work only when a slot is free. The default is 2. The limit does not apply to the next step after you approve. |
| Auto-start | `sessions.autoStart` | Whether Volant can [start work automatically](starting-work.md#start-work-automatically) on this computer. On by default. |
| Artifact folder | `sessions.artifactsFolder` | Where agents put the plans and reports they make, such as `.wip/artifacts`. |

## Display

| Field | settings.json key | What it does |
|---|---|---|
| Focus mode | `web.focusMode` | Shows each reply's main points and collapses the rest until you open the reply. On by default. |
| Show message times and notes | `web.messageTimes` | Shows the time and notes on every message. When off, a message shows its time and notes while you point at the message or move the keyboard focus into the message. A message that is waiting to be sent or is not confirmed always shows them. |
| Dictation | `web.dictation` | [What recognizes your speech](dictation.md). |
| Hold to talk key | `web.holdToTalkKey` | Hold the key to speak, and release the key to send. The default is Ctrl+Space. |
| Hold to talk (experimental) | `web.holdToTalk` | Shows a round mic button on a touch screen. Off by default. |

## Appearance

- **Color scheme** is **Light**, **Dark** or **System**. **System** follows each device.
- **Light theme** and **Dark theme** apply on every device.
- **Import VS Code theme…** adds a theme from VS Code on this computer, or from a theme's `.json` file.
- **Background image** shows a picture behind the page. You can set one picture for the light scheme and one for the dark scheme, each of up to 10 MB. **Dim** and **Blur** keep the text readable.
- English is the only language so far. Dates and numbers that the page writes follow the first of your browser's languages that is also the page's, such as English (United Kingdom), and US English when none of your languages matches. Dates inside text from the server, such as when a snooze ends, are always in US format.

To change a theme yourself, select **Copy to themes folder** in the theme's ⋯ menu, edit the `.css` file, and reload the page.

## Edit the settings file

Most settings are in `~/.volant/settings.json`, and you can edit the file by hand. Volant applies a change when you save the file. Only the web UI's port (`web.port`) needs a restart. A project's **Auto-start** is not in this file: Volant keeps the setting in its database, separately on each computer.

```json
{
  "sessions": {
    "concurrency": 2,
    "autoStart": true,
    "artifactsFolder": ".wip/artifacts"
  },
  "web": {
    "focusMode": true,
    "messageTimes": false
  }
}
```

If the file has a mistake, Settings shows what is wrong.
