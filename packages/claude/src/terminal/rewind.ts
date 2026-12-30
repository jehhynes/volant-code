import { holdsPrompt } from './input.js';
import type { InputScreen } from './input.js';

/** The operator's prompt the transcript ends with: nothing on the main thread, such as a reply, follows its line yet. */
interface OpenPrompt {
  /** The line's `parentUuid`, null for a conversation's first. */
  parent: string | null;
  text: string;
  /** The messages the line stands for: several typed as one share it. */
  messages: readonly string[];
  launch: string | null;
  /** Whether the screen showed a turn since the line was read. */
  ran: boolean;
}

/**
 * Finds the prompts Claude Code rewound into a terminal session's input box (M213), from the prompt lines the conversation reads and the screen.
 * `takeBack` hears the messages of each one, which Claude never got.
 */
export class RewindWatch {
  #open: OpenPrompt | null = null;
  #rewound = false;

  constructor(private readonly takeBack: (messageIds: readonly string[]) => void) {}

  /** The prompt the transcript read so far ends with, which nothing has answered, for `rewound`; null when it ends otherwise. */
  get prompt(): object | null {
    return this.#open;
  }

  /** Whether the transcript ends with a prompt the screen showed rewound, so no turn runs though the last line is the prompt's. */
  get rewoundLast(): boolean {
    return this.#rewound;
  }

  /** The transcript no longer ends with the prompt: something answered it, or another transcript is read. */
  clear(): void {
    this.#open = null;
    this.#rewound = false;
  }

  /**
   * Keeps an operator's prompt line as the one the transcript ends with. When the prompt before it had the same parent and nothing answered it,
   * Claude Code had rewound that one into its input box, where the operator changed or replaced it (M213). A line that does not state its parent
   * says nothing, nor does one read under another launch.
   */
  prompted(text: string, parent: unknown, messages: readonly string[], launch: string | null): void {
    const before = this.#open;

    this.clear();

    if (parent !== null && typeof parent !== 'string') return;
    if (before !== null && before.parent === parent && before.launch === launch) this.takeBack(before.messages);
    this.#open = { parent, text, messages, launch, ran: false };
  }

  /**
   * Whether the screen shows that Claude Code rewound the prompt the transcript ends with into its input box, as Esc before the reply's first token
   * does without a transcript line or a hook (M213); its messages are then taken back. The screen must have shown the prompt's turn first: Claude
   * Code writes the line before it redraws, so a screen just after Enter still holds the prompt. `prompt` is the one the transcript ended with
   * before the screen was read: one answered since, or a newer one, is not what the screen shows.
   */
  rewound(screen: InputScreen, prompt: object | null, launch: string | null): boolean {
    const open = this.#open;

    if (open === null || open !== prompt || open.launch !== launch) return false;

    if (screen.turn) {
      open.ran = true;
      return false;
    }

    if (!open.ran || screen.menu || screen.subagent || !holdsPrompt(screen.draft, open.text)) return false;

    this.#open = null;
    this.#rewound = true;
    this.takeBack(open.messages);
    return true;
  }
}
