import type { ComponentChild, VNode } from 'preact';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { expect, it } from 'vitest';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';
import { questionLedger } from '@volant/shared/conversation/questions';
import { showPseudo, untranslated } from '../../language/test/showPseudo.js';
import { ModelPicker } from '../../models/modelPicker.js';
import { inertControls } from '../../test/html.js';
import { cardHandlers, HARNESSES, markdownHandlers, message, NOTHING, reply, scope, session, startChapter, timelineHandlers, timelineUi, turnView, updateChapter } from '../../test/pageFixtures.js';
import { renderSessionNote, renderSubagentNote } from '../composer.js';
import { renderHeader } from '../header.js';
import { PermissionCardView } from '../permissionCard.js';
import { MarkdownLinksContext } from '../../markdown/markdownLinks.js';
import { CardActionsContext, QuestionCard } from '../questionCard.js';
import { renderTimeline } from '../timeline.js';
import type { TimelineData } from '../timeline.js';

const nothing = () => {};
const Picker = ModelPicker as unknown as (props: Record<string, unknown>) => VNode;
const Permission = PermissionCardView as (props: Record<string, unknown>) => VNode;
/** Data, which no language file holds: digits, so that a word outside the brackets is a text. */
const D = '7';
const timeline = (data: Partial<TimelineData>) => renderTimeline({ ...NOTHING, connected: true, scope, session: session({ title: D }), items: [], focusMode: true, ...timelineUi(), asker: D, drafting: false, now: 1000, ...data }, timelineHandlers(), cardHandlers());
const waits = (of: Partial<SessionView>) => timeline({ session: session({ title: D, state: 'waiting', ...of }) });
const request = (of: object) => waits({ interactions: [{ shape: 'request', id: D, title: D, kind: 'question', questions: [{ id: D, question: D, options: [] }, { id: '8', question: D, options: [D] }], decisions: [], ...of }], modes: { active: ['structured'] } });
const entry = (sessionId: string, state: 'running' | 'idle' | 'ended' | 'failed' | 'starting' | 'waiting', parentId?: string) => ({ sessionId, title: D, state, startedAt: 0, harness: D, ...(parentId === undefined ? {} : { parentId }) });
const header = { notices: [], sources: [], repos: [], autoStart: true, harnesses: HARNESSES };
const workItem = { ...scope.workItem!, title: D, sessionId: 's1', sessionTitle: D, harness: D, sessions: [entry('c1', 'running', 's1'), entry('s0', 'ended'), entry('s2', 'failed'), entry('s3', 'starting'), entry('s4', 'waiting')] };
const ledger = questionLedger([{ type: 'reply', id: 'r1', kind: 'reply', opening: '1. **7.** 7? {#one}\n   - A) 7 (recommended)\n   - B) 8\n2. **8.** 8? {#two}\n   - A) 7\n   - B) 8', withdrawn: false, at: 1 }]);
const card = ledger.cards.get('reply:r1')!;
const model = { harness: '1', id: D, label: D, coding: null, efforts: [D], speeds: ['standard', '8'], isDefault: true, from: 'listed', hidden: false, via: 'sign-in', shown: true, rule: 'newest' } as const;

it.each<[string, () => ComponentChild[]]>([
  ['the timeline', () => [
    timeline({ session: null }), timeline({}), timeline({ session: session({ state: 'ended' }) }), waits({ waitingFor: 'question' }), waits({ waitingFor: 'permission' }), waits({}), timeline({ session: session({ state: 'running' }), now: 10 ** 9 }), timeline({ session: session({ state: 'starting' }) }),
    timeline({ session: session({ state: 'running', background: { agents: 1, shells: 2, other: 1 } }) }), timeline({ session: session({ state: 'running', background: { agents: 0, shells: 0, other: 0 } }) }),
    timeline({ items: [message('1', 1, { text: D }), reply('2', 2, { kind: 'aside', opening: D }), reply('3', 3, { opening: D })], chapters: [turnView('1', [startChapter('1', 3), updateChapter('2', 1)], { finalReplyId: '3' })], open: new Set(['1']) }),
    timeline({ items: [message('4', 1, { text: '[from parent Claude session s9]\n\n7', fromSession: 's9', sender: { name: D, workItemId: 1 } }), message('5', 2, { text: D, delivery: 'refused', error: D }), message('6', 3, { text: D, withdrawn: true })] }),
  ]],
  ['the prompts', () => [request({}), request({ kind: 'permission', questions: [] }), <Permission card={{ id: D, tool: D, summary: D, detail: D, asker: { kind: 'agent', label: D }, why: D, since: 0, expires: 9000, decisions: [{ id: D, kind: 'deny', label: D, reason: { placeholder: D } }], notNow: null }} now={() => 1000} values={new Map()} actions={{}} />]],
  ['the question card', () => [undefined, { step: 'two', picks: {} }].map((draft) => <CardActionsContext.Provider value={{} as never}><QuestionCard card={card} draft={draft as never} render={{ canAnswer: true }} /></CardActionsContext.Provider>)],
  ['the notes of a session that takes no message', () => [...(['read-only', 'resumes', 'running', 'child'] as const).map((earlier) => renderSessionNote(session({ earlier } as never), {} as never, 1)), ...[true, false].flatMap((nested) => [null, D].map((error) => renderSubagentNote(session({ title: D }), nested, {} as never, error)))]],
  ['the header', () => [inertControls(renderHeader({ header, scope: { ...scope, title: D, workItem, sessionId: 's1' }, session: session({ id: 's1', title: D, harness: D }) } as never, 0, false))]],
  ['the model picker', () => [{ harness: '1' }, { harness: '1', model: { id: '9' } }, { harness: '1', model: { id: D }, speed: '8' }].map((value) => <Picker value={value} onChange={nothing} harnesses={[{ id: '1', mark: { id: '1', label: D, icon: '' }, list: { providers: [], models: [model] } }]} variant="chip" />)],
])('takes all text of %s from the language files', (_name, drawn) => {
  showPseudo();

  const root = document.createElement('div');

  document.body.replaceChildren(root);

  act(() => render(<MarkdownLinksContext.Provider value={markdownHandlers()}>{drawn().map((one, at) => <div key={at}>{one}</div>)}</MarkdownLinksContext.Provider>, root));
  // What a click opens: the header's menus and the picker's list.
  for (const button of root.querySelectorAll<HTMLElement>('button[aria-haspopup]')) act(() => button.click());
  expect(untranslated(document.body, 'time, .body, .markdown')).toEqual([]);
  expect(document.body.textContent).not.toMatch(/\b(?:conversation|models|list|state|app|common)\.\w+\./);
});
