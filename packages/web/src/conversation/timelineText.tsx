import type { ComponentChild } from 'preact';
import { questionSegments } from './questionDisplay.js';

const DAY = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
const DAY_WITH_YEAR = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });

/** A day as its divider names it: "Today", "Yesterday", the weekday and date this year, or the full date with the year. */
export function dayLabel(at: number, now: number): string {
  const midnight = (time: number): number => new Date(new Date(time).getFullYear(), new Date(time).getMonth(), new Date(time).getDate()).getTime();
  // Rounded, since a day with a daylight saving change is 23 or 25 hours long.
  const days = Math.round((midnight(now) - midnight(at)) / 86_400_000);

  return days === 0 ? 'Today' : days === 1 ? 'Yesterday' : (new Date(at).getFullYear() === new Date(now).getFullYear() ? DAY : DAY_WITH_YEAR).format(at);
}

/** A run of questions with text after it, folded into one line, "2 questions — answer below", that opens it; `skipped` keeps it from the keyboard. */
function QuestionsFold({ fold, count, open, skipped, children }: { fold: string; count: number; open: boolean; skipped: boolean; children: ComponentChild }) {
  return (
    <details class="fold questions-fold" data-fold={fold} open={open}>
      <summary tabIndex={skipped ? -1 : undefined}>
        {`${count} question${count === 1 ? '' : 's'} — answer below`}
        <span class="codicon codicon-chevron-right fold-chevron" aria-hidden="true"></span>
      </summary>
      <div class="was">{children}</div>
    </details>
  );
}

/**
 * A reply's Markdown, its `{#slug}` ids kept (`withQuestionIds`), when its card draws its questions: questions that end it are left out;
 * questions with text after them stay in place, folded into one line that opens them (`QuestionsFold`). `ends` is false for text the details
 * follow, whose questions all fold. `markdown` draws a piece of the text and takes its ids off; `skipped` keeps the folds from the keyboard, as
 * in a folded reply's fade. `closed`: its card's one line opens to the questions, so all are left out.
 */
export function withoutQuestions(source: string, key: string, open: ReadonlySet<string>, markdown: (text: string) => ComponentChild, ends = true, skipped = false, closed = false): ComponentChild {
  const segments = questionSegments(source);

  if (segments === null) {
    return markdown(source);
  }

  // The last run of questions, when only blank lines follow it, ends the message as the rules ask, and the card alone shows it.
  const last = segments.reduce((found, segment, index) => (segment.questions > 0 ? index : found), -1);
  const ending = ends && segments.slice(last + 1).every((segment) => segment.text.trim() === '');

  return segments.map((segment, index) => {
    if (segment.questions === 0) {
      return segment.text.trim() === '' ? null : markdown(segment.text);
    }

    if (closed || (ending && index === last)) {
      return null;
    }

    const fold = `questions:${key}:${index}`;

    return (
      <QuestionsFold key={fold} fold={fold} count={segment.questions} open={open.has(fold)} skipped={skipped}>
        {markdown(segment.text)}
      </QuestionsFold>
    );
  });
}
