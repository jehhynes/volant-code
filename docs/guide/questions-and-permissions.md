# Questions and permissions

An agent that needs you asks in its conversation, and waits for your answer. Claude Code, Codex and Antigravity all ask in one consistent way.

## Answer a question

A question card shows one question at a time.

1. Pick an option. Where several can apply, pick them all and press **Next**.
2. To answer in your own words, or to add to your choice, type in **Comment, or your own answer**.
3. After the last question, press **Send**. The agent sees nothing before that, so you can go back and change an answer.

Press **Skip question** to leave one blank, or the **X** to dismiss them all.

With the card focused and the cursor outside a text field, you can use the keyboard: 1 to 8 pick an option, Enter goes on or sends, and Backspace goes back.

## Answer a permission request

A permission card says what the agent wants to do and why.

- **Allow once** allows only this.
- **Allow always** saves a rule, so the agent does not ask for the same thing again. The button names the rule; press it twice.
- **Deny** refuses. Type a reason beside it to tell the agent what to do instead.
- **More choices…** opens the agent's own prompt in the Console.

A message you send meanwhile waits until you have answered.

When a session that another session started needs you, its card shows in the main session's conversation too, titled with its name. Answer it there, or press the name to open that session.

## Decide how often an agent asks

The permission mode sets what a session may do without asking:

| Mode | What it does |
|---|---|
| Accept edits | Edits files without asking, and asks before most other things. |
| Auto | Lets the agent decide which actions need your answer. |
| Bypass permissions | Never asks. Use it only where a mistake can do no harm. |

Codex also has a sandbox. In Accept edits it runs commands inside the sandbox without asking, and asks before anything that leaves it or uses the network. In Auto, the sandbox can use the network.

To change the mode of one session, while the agent is not working:

1. Press the button with the agent and model, left of the mic.
2. Press the permission button at the bottom of the list, and choose a mode.
3. Send a message. The change applies from that message on.

For new sessions, set each agent's mode in Settings › Models and harnesses.
