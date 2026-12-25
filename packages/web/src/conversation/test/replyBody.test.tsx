import { describe, expect, it } from 'vitest';
import { hasDetails, ReplyBody } from '../replyBody.js';
import { html } from '../../test/html.js';

const render = (text: string) => <p>{text.trim()}</p>;
const body = (opening: string, primary: string | null, folded: boolean): string => html(<ReplyBody opening={opening} primary={primary} folded={folded} markdown={render} />);

describe("a reply's body", () => {
  it('tells a reply that is all primary response from one with details', () => {
    expect(hasDetails('Done.', 'Done.')).toBe(false);
    expect(hasDetails(' Done.\n', 'Done.')).toBe(false);
    expect(hasDetails('Done.\n\nMore.', 'Done.')).toBe(true);
  });

  it('draws only the primary response while folded, else the primary response then the details', () => {
    expect(body('Done.\n\nMore.', 'Done.', true)).toBe('<div class="reply-primary"><p>Done.</p></div>');
    expect(body('Done.\n\nMore.', 'Done.', false)).toBe('<div class="reply-primary"><p>Done.</p></div><div class="reply-details"><p>More.</p></div>');
    expect(body('Done.', 'Done.', false)).toBe('<div class="reply-primary"><p>Done.</p></div>');
    // A reply that does not start with its primary response, as an older reply's passage: the text as written, rather than the passage twice.
    expect(body('Intro.\n\nDone.', 'Done.', false)).toBe('<div class="reply-primary"><p>Intro.\n\nDone.</p></div>');
    // One with no primary response known yet draws as it will once it is.
    expect(body('Done.', null, false)).toBe(body('Done.', 'Done.', false));
  });
});
