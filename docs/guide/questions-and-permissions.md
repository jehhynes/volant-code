# Questions and permissions

An agent that needs you asks in the conversation, and waits for your answer. Claude Code, Codex and Antigravity all ask in one consistent way.

## Answer a question

A question card shows one question at a time.

1. Select an option. Where several options can apply, select each one and press **Next**.
2. To answer in your own words, or to add to your selection, type in **Comment, or your own answer**.
3. After the last question, press **Send**. The agent sees nothing before that, so you can go back and change an answer.

Press **Skip question** to leave a question blank, or press the **X** to dismiss every question.

With the card focused and the cursor outside a text field, you can use the keyboard: 1 to 8 select an option, Enter goes on or sends, and Backspace goes back.

## Answer a permission request

A permission card says what the agent wants to do and why.

- **Allow once** allows only this request.
- **Allow always** saves a rule, so the agent does not ask for the same thing again. The button shows the rule. Press the button twice to confirm.
- **Deny** refuses the request. To tell the agent what to do instead, type a reason beside **Deny**.
- **More choices…** opens the agent's own prompt in the Console.

If you send a message before you answer, Volant sends the message to the agent after you answer.

A session can start other sessions. When one of those sessions needs you, its card also shows in the main session's conversation, with the other session's name as the title. Answer the card in the main session, or press the name to open the other session.

## Decide how often an agent asks

The permission mode sets what a session may do without asking:

| Mode | What it does |
|---|---|
| Accept edits | Edits files without asking, and asks before most other things. |
| Auto | Lets the agent decide which actions need your answer. |
| Bypass permissions | Never asks. Use this mode only where a mistake can do no harm. |

Codex also has a sandbox. In Accept edits, Codex runs commands inside the sandbox without asking, and asks before a command runs outside the sandbox or uses the network. In Auto, the sandbox can use the network.

To change the mode of one session, while the agent is not working:

1. Press the button with the agent and model, left of the mic.
2. Press the permission button at the bottom of the list, and select a mode.
3. Send a message. The change applies from that message on.

For new sessions, set each agent's mode in Settings › Models and harnesses.
