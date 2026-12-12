import { describe, expect, it } from 'vitest';
import { arrived, sentMessage, withSent, withSentAnswers } from '../sentMessage.js';
import { message, questionsOf, reply } from '../../test/pageFixtures.js';

describe('a message the page sent', () => {
  const older = message('m1', 1, { text: 'same words' });
  const sent = sentMessage([older], { sessionId: 's', workItemId: 1, text: 'same words', origin: 'typed', at: 5 });

  it("shows after the items until the server's own message does, told from an older one with the same text", () => {
    expect(withSent([older], [sent]).map((item) => [item.id, item.provisional])).toEqual([
      ['m1', false],
      [sent.id, true],
    ]);
    expect(withSent([older], [{ ...sent, messageId: 'm3' }]).map((item) => item.id)).toEqual(['m1', 'm3']);
    expect(arrived(sent, [older, message('m2', 2, { text: 'other words' })])).toBe(false);
    expect(arrived(sent, [older, message('m2', 2, { text: 'same words' })])).toBe(true);
    // Once its answer named the server's message, only that one counts.
    expect(arrived({ ...sent, messageId: 'm3' }, [older, message('m2', 2, { text: 'same words' })])).toBe(false);
    expect(withSent([older, message('m3', 3, { text: 'same words' })], [{ ...sent, messageId: 'm3' }]).map((item) => item.id)).toEqual(['m1', 'm3']);
  });

  it('takes a new answer message for the same questions, whose text the server writes and may add dismissals to', () => {
    const answers = sentMessage([], { sessionId: 's', workItemId: 1, text: '[answers]\n- pick-one: Pick one: → A) Red', origin: 'typed', at: 5 });

    expect(arrived(answers, [message('m2', 2, { text: '[answers]\n- pick-one: Pick one: → A) Red\n- other-one: Other one: → No answer (dismissed)' })])).toBe(true);
    // Another card's answers, sent at the same time, are not these.
    expect(arrived(answers, [message('m3', 3, { text: '[answers]\n- blue-one: Blue one? → B) Yes' })])).toBe(false);
  });

  it("shows a card's open questions it answers as answered and sending, and leaves the others as the server has them", () => {
    const items = [reply('r1', 1, { opening: '1. First? {#first-one}\n   - A) x\n   - B) y\n2. Second? {#second-one}\n   - A) x\n   - B) y' })];
    const questions = questionsOf(items);
    const answers = { ...sentMessage(items, { sessionId: 's', workItemId: 1, text: '[answers]', origin: 'typed' as const, at: 5 }), card: 'reply:r1', answers: [{ slug: 'first-one', letters: ['B'], other: 'soon' }] };
    const shown = withSentAnswers(questions, [answers])!;

    expect(shown.cards[0]!.questions.map((one) => [one.question.slug, one.state, one.answer])).toEqual([
      ['first-one', 'answered', { messageId: answers.id, letters: ['B'], other: 'soon', via: 'card', sending: true }],
      ['second-one', 'open', null],
    ]);
    expect(shown.answers[answers.id]).toEqual(['reply:r1#first-one']);
    expect(withSentAnswers(questions, [])).toBe(questions);
  });
});
