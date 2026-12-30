# Questions and permissions

An agent that needs you asks in the conversation. Claude Code, Codex and Antigravity all ask in one consistent way.

## Answer a question

A question card shows one question at a time.

1. Select an option, or select every option that applies. If **Next** shows, press it.
2. To answer in your own words, or to add to your selection, type in **Comment, or your own answer**.
3. When the send button shows, press it. The button shows what Volant will send, such as **Send answer**, **Send 3 answers**, **Send 2, skip 1** or **Skip all 3**. The agent sees nothing before that, so you can go back and change an answer.

To go to the next question without an answer, press **Skip question** when it shows. To dismiss the whole card, press the **×**. You can open skipped questions again and answer them. The **×** then closes the card, and the questions stay skipped.

With the card focused and the cursor outside a text field, you can use the keyboard: 1 to 8 select an option, Enter goes on or sends, and Backspace goes back.

## Answer a permission request

A permission card says what the agent wants to do and why.

- **Allow once** allows only this request.
- A choice that also covers later requests shows its scope on the button. For example, **Allow these files for this session** ends with the session, and another choice can save a rule for all sessions. Press the button twice to confirm.
- **Deny** refuses the request. If a text box shows beside **Deny**, type there what the agent should do instead. **Deny and stop** also stops the turn.
- **More choices…** opens the agent's own prompt in the Console.

If a countdown shows, the agent decides without your answer when the time runs out.

If you send a message before you answer, Volant sends the message to the agent after you answer.

A session can start other sessions. When one of those sessions needs you, its card also shows in the main session's conversation, with the other session's name as the title. Answer the card in the main session, or press the name to open the other session.

## Decide how often an agent asks

The permission mode sets what a session may do without asking:

| Mode | What it does |
|---|---|
| Accept edits | Edits files without asking, and asks before most other things. |
| Auto | Lets the agent decide which actions need your answer. |
| Bypass permissions | Never asks. Use this mode only where a mistake can do no harm. |

Codex also has a sandbox. In **Accept edits**, Codex runs commands inside the sandbox without asking, and asks before a command runs outside the sandbox or uses the network. In **Auto**, the sandbox can use the network.

To change the mode of one session, while the agent is not working:

1. Press the button with the agent and model, left of the mic.
2. Press the permission button at the bottom of the list, and select a mode.
3. Send a message. The change applies from that message on.

For new sessions, set each agent's **Permission mode** in Settings › Models and harnesses.
