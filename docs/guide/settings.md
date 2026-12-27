# Settings

Open Settings with the gear icon. Changes wait until you select **Save**; **Discard** drops them.

## Find a setting

**This environment** is the computer whose page you have open.

- **General:** its name and icon, version and [updates](update-and-uninstall.md), and [Connect your process](getting-started.md#let-an-agent-connect-your-process).
- **Devices:** [phones and other devices](devices.md), and [other computers](several-computers.md).
- **Advanced:** where the settings file is.

**The project** is the one chosen in the picker.

- **General:** its name and color, and whether its work may start by itself.
- **Repositories:** the code its agents work on.
- **Sources:** where its [tickets](sources.md) come from.
- **Playbooks:** [how agents do each kind of work](playbooks.md).
- **Schedules:** [work that runs at set times](starting-work.md#schedules).

**All projects**

- **Sessions:** how many run at once, and whether work may start by itself.
- **Models and harnesses:** your agents, and the model each one uses.
- **Triage:** how [tickets are matched to playbooks](playbooks.md#how-triage-chooses-a-playbook).
- **Plugins:** [adding to Volant Code](installing-plugins.md).

**App**

- **Display:** how conversations look, and [dictation](dictation.md).
- **Appearance:** language, colors, themes and background images.
- **Embedded browser:** [links as tabs inside a work item](install-browser-extension.md#embedded-browser-tabs).

On a paired device, a few of these are missing. Open them on the computer itself.

## Projects and repositories

A project keeps work that belongs together: its repositories, sources, playbooks and schedules.

1. In the project picker, choose **New project…**.
2. Type a **Key**, such as `my-app`, in lowercase letters, digits and hyphens, and select **Create**.
3. Open **Repositories** and select **Add repository**.
4. Fill in the **Name** as GitHub has it, such as `my-org/my-app`, and the **Folder** where you cloned it.
5. Select **Save**.

Changes are compared with the repository's default branch. To use another, set **Base**, such as `origin/develop`.

**Command folder** adds [your own slash commands](conversations.md#use-a-slash-command) to a repository's sessions. The same field on the project's **General** page adds them to every session of the project. Set both on the computer itself, not on a paired device.

**Remove project…** removes the project from Volant Code's settings. Your repositories stay.

## Models and harnesses

A harness is an agent's program: Claude Code, Codex or Antigravity. **Default model and harness** is what sessions use unless a playbook or you choose another.

Each agent has a card:

- Its **status** says whether it is ready. If not, the card shows the command that installs it, updates it or signs you in. Select **Refresh** afterwards.
- **On** offers the agent. Turn it off if you do not use it.
- **Default model** is the model and effort its sessions use.
- **Permission mode** is [how often it asks you](questions-and-permissions.md#decide-how-often-an-agent-asks). Claude Code and Codex start in Auto, and Antigravity in Accept edits.
- **Mode**, for Claude Code and Antigravity: a terminal session has a live [Console](conversations.md#console); a structured one does not.
- **Models** chooses which models you are offered. **Show older generations** lists the older ones.

To be offered the highest effort levels, turn on **Show extreme effort levels** at the top.

## Sessions

| Field | settings.json key | What it does |
|---|---|---|
| Session concurrency | `sessions.concurrency` | How many sessions run at once, from 1 to 10. The default is 2. The next step after you approve does not count. |
| Auto-start | `sessions.autoStart` | Whether work may [start by itself](starting-work.md#let-work-start-by-itself) on this computer. On by default. |
| Artifact folder | `sessions.artifactsFolder` | Where agents put the plans and reports they make, such as `.wip/artifacts`. |

## Display

| Field | settings.json key | What it does |
|---|---|---|
| Focus mode | `web.focusMode` | Shows each reply's main points and folds the rest until you open it. On by default. |
| Show message times and notes | `web.messageTimes` | Shows them on every message. Off, they show when you point at one. |
| Dictation | `web.dictation` | [What recognizes your speech](dictation.md). |
| Hold to talk key | `web.holdToTalkKey` | Hold it to speak, and release it to send. The default is Ctrl+Space. |
| Hold to talk (experimental) | `web.holdToTalk` | Shows a round mic button on a touch screen. Off by default. |

## Appearance

- **Language** is the language of the pages on every device. System follows each browser's language. A page changes its language when you reload it. English is the only language so far. Dates and numbers that the page writes follow the first of your browser's languages that is also the page's, such as English (United Kingdom), and US English when there is none. Dates inside text from the server, such as when a snooze ends, are always in US format.
- **Color scheme** is Light, Dark or System, which follows each device.
- **Light theme** and **Dark theme** apply on every device.
- **Import VS Code theme…** adds a theme from VS Code on this computer, or from a theme's `.json` file.
- **Background image** puts a picture behind the page, one for light and one for dark, of up to 10 MB. **Dim** and **Blur** keep the text readable.

To change a theme yourself, choose **Copy to themes folder** in its ⋯ menu, edit the `.css` file, and reload the page.

## Edit the settings file

Most settings are in `~/.volant/settings.json`, and you can edit it by hand. Volant Code picks up a change when you save the file. Only the web UI's port (`web.port`) needs a restart. A project's **Auto-start** is not in this file: Volant Code keeps it in its database, separately on each computer.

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

If the file has a mistake, Settings says what is wrong.
