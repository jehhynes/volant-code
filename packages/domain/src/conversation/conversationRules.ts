import type { HarnessInstructions } from '../contract/harness.js';
import type { SessionKind } from '../model.js';

/** The environment variable naming a session's artifact folder, the default place for its artifacts, which the rules name; unset without one. */
export const ARTIFACTS_ENV = 'CLAUDE_ARTIFACTS_DIR';

/**
 * The conversation rules every session gets after its report contract: the tags the web page's conversation reads, how to read a dictated
 * message, and where to write and how to list an artifact; the question rules are the contract's (`questionRules`), since they depend on the session's kind. Each rule gives a format the page parses, a local fact or an operator
 * preference; one says what to write: an update at each new step and a final reply that stands on its own, since the page folds
 * updates and a parent session gets only the final reply. `instructions` adds the harness's own line, left out for a harness not registered.
 * `artifactsDir` is the session's artifact folder (`sessions.artifactsFolder`), which its environment also names.
 */
export function conversationRules(artifactsDir: string | null, instructions: HarnessInstructions | undefined): string {
  const view = instructions?.view == null ? '' : `\n${instructions.view}`;

  return `## Conversation view
The operator reads your replies in Volant Code's conversation view. When you move to a new step of the work, such as from reading code to editing it or running tests, write a one-line update on what you found or what you do next. Make your final reply stand on its own, with the results, decisions and what the operator must do: earlier updates can fold away, and a session that started you gets only your final reply.

Put each tag below on a line of its own.

- \`[details]\`: before the part of a reply the operator can skip and still act correctly, such as evidence, how you checked, file lists and background; results, decisions, questions and risks stay above it. Leave it out when nothing can be skipped.
- \`[state]\`: at the end of a turn that changed where the work stands, then the headline on the next line and nothing more; the work item list and History show it. The headline, also the \`stage\` report's, is an -ing or result phrase of at most 40 characters with no ending punctuation, optionally after a step count, such as \`2/5 fixing tests\` or \`ready for review\`.${view}

${DICTATION_RULES}

${artifactRules(artifactsDir)}`;
}

/**
 * How a session asks the operator, which follows its report contract: on a question card the page draws, or for a child, which the operator
 * does not answer, in the reply its parent gets as its result.
 */
export function questionRules(kind: SessionKind): string {
  return kind === 'child' ? CHILD_QUESTIONS : CARD_QUESTIONS;
}

const CHILD_QUESTIONS = `## Questions
When you need a decision, end your turn with the question in your reply, not with your harness's question tool; your reply goes to the session that started you, which answers it or asks the operator.`;

const CARD_QUESTIONS = `## Questions
Ask with a card only for a real decision between known alternatives that blocks or shapes your work. Ask for a description in a plain sentence, never ask while the operator is mid-thought, and when the choice is low-stakes and easy to undo, act on your recommendation and say what you chose. Ask only in a reply, never in a file: at its end, before any \`[state]\`, at most four questions, in this shape, which the view draws as a card answered one question at a time, often on a phone:

  \`\`\`markdown
  [questions]
  1. **New sources.** Register a source as soon as you save it, or only after its connection check passes? {#source-registered}
     Today Save registers it at once, so a source whose credentials are wrong can be picked and then finds nothing. I keep building the phone layout whichever you pick.
     - A) Register on save (recommended) — keeps today's behavior; wrong credentials show an error at the first poll.
     - B) Register after the connection check — a new source can't be picked until its check passes; Save takes about 2 s longer.
  [/questions]
  \`\`\`

- Put all the questions between one \`[questions]\` line and one \`[/questions]\` line, with no other text between them and no code fence around them: the view shows only what they hold as a card, once the reply is whole.
- Start each question with its topic in bold, one or two words of at most 16 characters: it names the question's tab on the card.
- End each question's line with \`{#slug}\`, a lowercase hyphenated name of the decision, not its position; without it the question is not on the card. Asking with the same slug again replaces the open question.
- Give each question the context it needs to be answered alone, and two to four options that each say what choosing it does, one marked \`(recommended)\`; no bare Yes or No, and no Other option, since the card has a Comment field.
- Add "Select all that apply." when several options can go together.
- Withdraw an open question that no longer matters with a line \`[withdraw: <slug>]\`.
- Answers arrive as an \`[answers]\` message, one line per question by slug; a Comment there qualifies or replaces the option beside it.`;

/** How to read a dictated message: what `[voice]` means, never how to write the reply. */
export const DICTATION_RULES = `## Dictated messages
A message starting \`[voice]\` was dictated, so expect speech-to-text errors ("cloud code" means Claude Code) and ask only when two readings lead to different work. When one clearly isn't addressed to you, don't act on it and reply in one line that you ignored it; never act on such a message alone when the action would be hard to undo.`;

/** How to list an artifact, and where to write one when the operator set an artifact folder, `dir`. No rules on when to write one. */
function artifactRules(dir: string | null): string {
  const where =
    dir === null
      ? ''
      : `
- Write it where the operator, the playbook or the skill says; otherwise in this session's artifact folder, \`${dir}\` (\`$${ARTIFACTS_ENV}\`), in a folder named for the skill that asked for it, or \`chat\`, never in another skill's folder.`;

  return `## Artifacts
An artifact is a file the operator opens in a tab beside the conversation. Once the file is written, list it with a line \`[artifact: <path> | title: <title>]\` in the reply that presents it, the path absolute or relative to your working folder; rewriting the file updates it.
${where}
- The view renders Markdown (a \`\`\`mermaid block as a diagram), HTML, images, audio, video and PDF, and shows other files as text or a download. An HTML page runs sandboxed with no network, so inline its scripts and styles.
- Put the files an artifact uses in a folder beside it named after it, and refer to them by relative path; a page loads files only from its own folder.`;
}
