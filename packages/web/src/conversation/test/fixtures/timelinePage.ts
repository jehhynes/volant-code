// The page for timelineLayout.int.test.ts, bundled for a real browser: the whole page, started as entry.ts starts it, over a fake server that
// opens one work item whose conversation holds one of every kind of item. `?end=` chooses what ends it (working, activity, permission, question,
// native-permission, prompt, server, background, idle), `?updates=1` gives its first turn nine progress replies, `?tail=N` ends it with N more, each turn
// with its tool call chapters, whose calls lines read 25 calls, `?times=1` shows message times,
// `?typed=1` types the answer to the first card as a message, `?long=1` makes a sender's name, a work item's title, a slash command and a held
// message's reason long and adds a long note, an unbroken one and one of two lines, `?calm=1` ends it before the held message,
// `?skipped=1` has the second of the first card's questions skipped, `?command=N` gives the permission
// card a command of N lines, and `?fold=0` turns Focus mode off.
import { startPage } from '../../../main.js';
import { FakeDictation, importFakeDictation, withFakeDictation } from '../../../test/fakeDictation.js';
import { LINK_KINDS } from '../../../test/linkKinds.js';

const params = new URLSearchParams(location.search);
const end = params.get('end') ?? 'working';
const DAY = 86_400_000;
const now = Date.now();
const t0 = now - DAY - 3_600_000;
let ord = 0;
const msg = (text: string, extra: Record<string, unknown> = {}) => ({ type: 'message', id: `m${ord}`, sessionId: 's', workItemId: 1, at: (extra.at as number) ?? t0 + ord * 60_000, ord: ord++, provisional: false, withdrawn: false, origin: 'typed', text, delivery: 'sent', error: null, ...extra });
const reply = (opening: string, extra: Record<string, unknown> = {}) => ({ type: 'reply', id: `r${ord}`, sessionId: 's', at: (extra.at as number) ?? t0 + ord * 60_000, ord: ord++, provisional: false, kind: 'reply', answers: null, opening, withdrawn: false, unread: false, primaryResponse: null, ...extra });

const HANDOFF = 'Continue this work item from its earlier sessions. Read /tmp/handoff.md first. Tool output is left out: check the worktree before you rely on what they say about its files.\n\nPick up the export bug from here.';
const primary1 = 'The export failed because the date column was parsed in local time. I fixed the parser and added a test.';
const details1 = '\n\n**What I checked**\n\n- `src/export/dates.ts` parsed `2026-03-01` with `new Date(string)`, which is local time.\n- The CSV writer then shifted it by the UTC offset.\n- Three other callers use the same helper.\n\n```ts\nexport function parseDay(text: string): Date {\n  return new Date(`${text}T00:00:00Z`);\n}\n```\n\n| File | Change |\n|---|---|\n| dates.ts | parse as UTC |\n| dates.test.ts | new test |\n\nAll 42 tests pass.';
const qText = '\n\n1. **Scope.** Fix the three other callers now, or leave them? {#other-callers}\n   They share the helper.\n   - A) Fix them now (recommended) — one commit.\n   - B) Leave them — smaller change.\n2. **Release note.** Add one? {#release-note}\n   - A) Yes (recommended) — one line.\n   - B) No — skip it.';

const items: unknown[] = [];
items.push(msg(HANDOFF));
const asked = msg('The CSV export shows every date a day early for customers west of UTC. Can you find out why and fix it?') as { id: string; at: number }; items.push(asked);
const UPDATES = [
  'I am reading the export module and its tests first, so I can see where the date column is built before I change anything.',
  'The CSV writer takes each row from `buildRows` in `src/export/rows.ts`. The date reaches it already formatted, so the shift happens earlier, in the helper that parses the stored value.',
  'Found it: `parseDay` in `src/export/dates.ts` calls `new Date(text)` on a date-only string. I am checking how the runtime reads that form in each time zone.',
  'Confirmed with a small script: with the zone set to Los Angeles the parsed value lands on the evening before. That matches the report from customers west of UTC.',
  'Searching for other callers of `parseDay`. There are three: the invoice export, the audit log and the weekly summary. I will check whether each has the same problem.',
  'The invoice export and the weekly summary pass date-only strings too. The audit log passes a full timestamp, which is not affected.',
  'I changed `parseDay` to build the date in UTC and added a test that runs it under two time zones. Running the export tests now.',
  'The export tests pass. Two snapshot tests in the weekly summary fail because their expected dates were a day early; I am updating those snapshots and reading each change.',
  'All 42 tests pass. I am reading the diff once more and writing up what I checked.',
];
const firstUpdates = (params.get('updates') === '1' ? UPDATES : ['Looking at the export module first.', 'Found the date parsing helper; checking its callers.']).map((text) => reply(text, { kind: 'aside' }) as { id: string; at: number });
items.push(...firstUpdates);
const r1 = reply(primary1 + details1, { primaryResponse: primary1 }) as { id: string; at: number }; items.push(r1);
const long = params.get('long') === '1';
items.push(msg(long ? '/review-and-summarize-every-changed-file-in-the-export-and-import-packages:with-a-very-long-skill-name --base origin/main --head fix/export-dates' : '/compact', {}));
items.push(msg('great, also please check the importer for the same thing', { origin: 'voice' }));
if (params.get('files') === '1') items.push(msg('Two pictures and a file. @/tmp/volant-pasted-1000/w1/pasted-20261222-175628-072e40.png @/tmp/volant-pasted-1000/w1/pasted-20261222-175633-a68559.png @/tmp/volant-pasted-1000/w1/attached-20261222-175634-b68559-notes.pdf'));
items.push(msg('[from parent Claude session s1]\nCheck the importer for local-time parsing and report back.\nOnly read; change nothing.', { fromSession: 's1', sender: { name: 'Claude s1', workItemId: 1 } }));
items.push(msg('[from child Codex session c1] finished:\nThe importer parses dates as UTC already. No change needed.\n\nChecked import/dates.ts and its 4 callers.', { fromSession: 'c1', sender: { name: 'Finder (importer)', workItemId: 1 } }));
items.push(msg('[from child Codex session c2] failed: The harness exited with code 1.', { fromSession: 'c2', sender: { name: long ? 'Finder (every caller of the date parsing helper in the export, import and reporting packages)' : 'Codex c2', workItemId: 1 } }));
if (long) items.push(msg('[from Codex session s-9 on laptop · Rework the weekly summary so its dates follow the account time zone and not the server time zone]\nThe summary now reads the account time zone.', { fromSession: 's-9', sender: { name: 'Codex s-9-with-an-unbroken-identifier-that-is-longer-than-a-phone-is-wide-0123456789 on laptop', workItemId: 2 } }));
items.push(msg('[from Volant Code]\nYour message to laptop:s-51 was delivered.', { sender: { name: 'Volant Code' } }));
items.push(reply('Allowed once from Android · Chrome.', { kind: 'note' }));
if (long) {
  items.push(reply('Started a Claude session, b0f48c4c: Plan and build a Volant Code change in this worktree (D:/git/volant-code.worktrees/note-gist-cut, branch fix/note-gist-cut, from origin/main), then reply with the commits.', { kind: 'note' }));
  items.push(reply(`Codex warns: ${'unbroken-'.repeat(30)}end`, { kind: 'note' }));
  items.push(reply('Codex is retrying.\nAttempt 2 of 5.', { kind: 'note' }));
}
const r2primary = 'The importer is fine. Two decisions before I commit.';
const r2 = reply(r2primary + qText, { primaryResponse: r2primary + qText, at: now - 3 * 3_600_000 }) as { id: string }; items.push(r2);
const answerMsg = msg(params.get('typed') === '1' ? 'Fix them now, and no release note.' : '[answers]\n- other-callers: Fix the three other callers now, or leave them? → A) Fix them now\n- release-note: Add one? → B) No', { at: now - 3 * 3_600_000 + 60_000 }) as { id: string }; items.push(answerMsg);
items.push(reply('Fixing the other callers.', { kind: 'aside', at: now - 3 * 3_600_000 + 120_000 }));
const r3primary = 'All four callers now parse as UTC, and the plan is written up.';
items.push(reply(r3primary + '\n\n[Plan](plan.md)\n\nOne more thing to settle.\n\n[questions]\n1. **Push.** Push the branch now? {#push-now}\n   Nothing is pushed yet.\n   - A) Push now (recommended) — opens CI.\n   - B) Wait — keep it local.\n[/questions]\n\nThe suite passes either way.', { primaryResponse: null, at: now - 2 * 3_600_000 }));
const r3 = items.at(-1) as { id: string };
items.push(msg('Hold off on pushing; first run the full suite again.', { at: now - 3_500_000, delivery: 'open', hold: long ? { on: 'session', reason: 'the session is compacting its context and will take the message once the compaction of the whole conversation has finished' } : { on: 'permission', requestId: 'p1' } }));
items.push(msg('And squash the two commits.', { at: now - 3_400_000, delivery: 'unconfirmed', error: 'No answer from the session.' }));
// `?tail=N` ends the conversation with N progress replies, the agent's latest messages.
// `?calm=1` leaves out the held and unconfirmed messages.
if (params.get('calm') === '1') items.splice(-2);
const lastMessage = items.at(-1) as { id: string; at: number };
const tail = UPDATES.slice(0, Number(params.get('tail') ?? 0)).map((text, at) => reply(text, { kind: 'aside', at: lastMessage.at + (at + 1) * 60_000 }) as { id: string; at: number });
items.push(...tail);

// Each turn's chapters: Start's calls, then each update heading the calls after it, the first turn's last with none and a stage report
// after its second; a calls line reads 25 calls.
const chapter = (id: string, marker: unknown, count: number, from: number) => ({ id, marker, count, from, to: from + 90_000, ...(count === 0 ? { plain: true } : {}) });
const chaptersOf = (message: { id: string; at: number }, updates: Array<{ id: string; at: number }>, stage: boolean) => [
  chapter(`chapter:${message.id}:start`, { kind: 'start' }, 4, message.at),
  ...updates.flatMap((one, at) => [
    chapter(`chapter:${one.id}`, { kind: 'update', replyId: one.id }, stage && at === updates.length - 1 ? 0 : 3 + at, one.at),
    ...(stage && at === 1 ? [chapter('chapter:st1', { kind: 'stage', stateId: 'st1', headline: '2/3 fixing the parser' }, 5, one.at + 30_000)] : []),
  ]),
];
const turnOf = (message: { id: string; at: number }, updates: Array<{ id: string; at: number }>, final: { id: string; at: number } | null, stage: boolean) => {
  const chapters = chaptersOf(message, updates, stage);

  return { id: message.id, messageId: message.id, chapters, totals: { updates: updates.length + (stage ? 1 : 0), calls: chapters.reduce((sum, one) => sum + one.count, 0), from: message.at, to: (final ?? updates.at(-1) ?? message).at }, finished: final !== null || end === 'idle', finalReplyId: final?.id ?? null };
};
// Every later message its harness received starts a turn of its own, with no calls.
const later = (items as Array<{ type: string; id: string; at: number; delivery?: string; ord: number }>).filter((item) => item.type === 'message' && item.delivery === 'sent' && item.ord > (r1 as unknown as { ord: number }).ord && !(tail.length > 0 && item.id === lastMessage.id));
const turns = [
  turnOf(asked, firstUpdates, r1, true),
  ...later.map((message) => ({ id: message.id, messageId: message.id, chapters: [], totals: { updates: 0, calls: 0, from: message.at, to: message.at + 3_000 }, finished: true, finalReplyId: null })),
  ...(tail.length === 0 ? [] : [turnOf(lastMessage, tail, null, false)]),
];
const CALLS = Array.from({ length: 25 }, (_, at) => (at === 24 ? `Bash: npx vitest run ${'packages/export/src/dates/test/'.repeat(4)}dates.test.ts --reporter verbose` : `Read: src/export/file${at}.ts`));

const opt = (letter: string, label: string, description: string, recommended = false) => ({ letter, label, description, recommended });
const q = (replyId: string, slug: string, topic: string, text: string, context: string, options: unknown[], state: string, answer: unknown = null) => ({ key: `reply:${replyId}#${slug}`, card: `reply:${replyId}`, replyId, question: { number: 1, slug, topic, text, context, multi: false, options }, state, answer, reason: null, replacedBy: null });
const cards = [
  { key: `reply:${r2.id}`, replyId: r2.id, questions: [
    q(r2.id, 'other-callers', 'Scope', 'Fix the three other callers now, or leave them?', 'They share the helper.', [opt('A', 'Fix them now', 'one commit.', true), opt('B', 'Leave them', 'smaller change.')], 'answered', { messageId: answerMsg.id, letters: ['A'], other: '', via: 'card', sending: false }),
    q(r2.id, 'release-note', 'Release note', 'Add one?', '', [opt('A', 'Yes', 'one line.', true), opt('B', 'No', 'skip it.')], params.get('skipped') === '1' ? 'dismissed' : 'answered', params.get('skipped') === '1' ? { messageId: answerMsg.id, letters: [], other: '', via: 'card', sending: false } : { messageId: answerMsg.id, letters: ['B'], other: '', via: 'card', sending: false }),
  ] },
  { key: `reply:${r3.id}`, replyId: r3.id, questions: [
    // Four questions with names longer than their tabs' room.
    ...(end === 'questions' ? [
      q(r3.id, 'waiting-change', 'Keeping a waiting change and queued messages', 'Keep a waiting change at a restart?', '', [opt('A', 'Keep both', 'nothing is lost.', true), opt('B', 'Drop it', 'only the messages stay.')], 'open'),
      q(r3.id, 'full-paths', 'Full paths and other long extras', 'Show full paths?', '', [opt('A', 'When cut off', 'less to read.', true), opt('B', 'Always', 'one place to look.')], 'open'),
      q(r3.id, 'draft-mode', 'Draft permission after a harness change', 'Keep the mode?', '', [opt('A', 'Keep it', 'the nearest mode.', true), opt('B', 'Reset it', 'the default.')], 'open'),
    ] : []),
    q(r3.id, 'push-now', 'Push', 'Push the branch now?', 'Nothing is pushed yet.', [opt('A', 'Push now', 'opens CI.', true), opt('B', 'Wait', 'keep it local.')], 'open'),
  ] },
  { key: 'reply:gone', replyId: 'gone', questions: [
    q('gone', 'keep-flag', 'Flag', 'Keep the legacy export flag?', 'Asked last week.', [opt('A', 'Keep it', 'no change.', true), opt('B', 'Remove it', 'drops 40 lines.')], 'open'),
  ] },
];
const questions = { sessionId: 's', open: 2, oldest: 'reply:gone', drafts: {}, cards: [cards[2], cards[0], cards[1]], carried: ['reply:gone'], answers: { [answerMsg.id]: [`reply:${r2.id}#other-callers`, `reply:${r2.id}#release-note`] } };

const permission = { id: 'p1', tool: 'Bash', summary: params.has('command') ? Array.from({ length: Number(params.get('command')) }, (_, line) => `echo step ${line + 1}`).join('\n') : 'git push origin fix/export-dates', detail: null, asker: { kind: 'main' }, why: 'Pushes the branch to the remote.', since: now - 60_000, expires: null, decisions: [{ id: 'once', kind: 'allow-once', label: 'Allow once' }, { id: 'always', kind: 'allow-always', label: 'Allow always: git push (project settings)' }, { id: 'deny', kind: 'deny', label: 'Deny', reason: { placeholder: 'Tell Claude what to do differently' } }], more: true, notNow: null };
const nativeQuestion = { shape: 'request', id: 'q1', title: 'Codex asks', kind: 'question', questions: [{ id: 'port', question: 'Which port should the preview use?', options: ['8765', '8799'] }], decisions: [] };
const nativePermission = { shape: 'request', id: 'q2', title: 'Codex wants to run npm install', kind: 'permission', questions: [], decisions: [{ id: 'a', label: 'Yes' }, { id: 'b', label: 'Yes, and do not ask again' }, { id: 'c', label: 'No', reason: 'Tell Codex what to do instead' }] };
const serverRequest = { kind: 'message-approval', id: 7, machine: 'laptop', target: 'Codex s-51', summary: 'Send a message to Codex s-51 on laptop', detail: 'Please rebase onto main before you continue.', since: now - 30_000 };

const interactions = end === 'question' ? [nativeQuestion] : end === 'native-permission' ? [nativePermission] : end === 'prompt' ? [{ shape: 'terminal-prompt', title: 'Claude asks in its terminal' }] : [];
const state = end === 'working' || end === 'activity' ? 'running' : end === 'idle' ? 'idle' : end === 'background' ? 'idle' : 'waiting';
const session = { id: 's', title: 'Task session s', state, waitingFor: end === 'permission' || end === 'native-permission' ? 'permission' : end === 'question' || end === 'waiting' || end === 'prompt' ? 'question' : null, launch: 'L', current: true, conversation: 'full', reason: params.get('reason'), harness: 'claude', interactions, permissions: end === 'permission' ? [permission] : [], serverRequests: end === 'server' ? [serverRequest] : [], modes: { active: ['terminal'] }, background: end === 'background' ? { agents: 2, shells: 1, other: 0 } : null, limit: null, ...(end === 'activity' ? { activity: 'Bash: npm test -- --run packages/export' } : {}) };
const scope = { kind: 'page', key: 'pk', folder: '/w', title: 'Fix CSV export dates', scopeGen: 3, workItem: { workItemId: 1, title: 'Fix CSV export dates', sessionId: 's', state, conversation: 'full', unread: 0, sessions: [{ sessionId: 's0', startedAt: t0 - 86_400_000, harness: 'codex' }, { sessionId: 's', startedAt: t0, harness: 'claude' }] }, workItemId: 1, cwd: '/w', worktrees: ['/w'], sessionFolder: '/w', sessionId: 's' };
const row = { workItemId: 1, ticketId: null, title: 'Fix CSV export dates', priority: null, time: null, ticket: 'gh 1', sourceKind: 'github', url: '', playbook: 'dev:build', links: [], returned: 0, comment: null, mark: null, details: [], stripe: null, dim: false, actions: [], main: null, search: '', opens: [], band: null, history: null };
const hello = {
  key: 'pk',
  groups: [{ key: 'progress', title: 'progress', glyph: '\u{ea70}', empty: null, rows: [row] }],
  header: { notices: [], sources: [], repos: [], schedules: [], autoStart: true, harnesses: [{ id: 'claude', label: 'Claude', icon: 'M1 1h22v22H1z' }, { id: 'codex', label: 'Codex', icon: 'M1 1h22v22H1z' }] },
  scope, sessions: [session], items, chapters: turns, more: true, state: null, questions,
  artifacts: [{ path: 'chat/plan.md', owner: 'chat', kind: 'note', title: 'Export date fix plan', ext: 'md', type: 'markdown', updatedAt: now - 2 * 3_600_000 + 1000, announcedAt: now - 2 * 3_600_000 + 1000 }],
  settings: { focusMode: params.get('fold') !== '0', messageTimes: params.get('times') === '1' },
};

class Source {
  readonly listeners = new Map<string, Array<(event: { data: string }) => void>>();
  constructor(readonly url: string) {
    // The test sends the page an event of its stream.
    (window as { emit?: unknown }).emit = (type: string, event: Record<string, unknown>) => { for (const listener of this.listeners.get(type) ?? []) listener({ data: JSON.stringify({ type, ...event }) }); };
    setTimeout(() => { for (const listener of this.listeners.get('hello') ?? []) listener({ data: JSON.stringify({ type: 'hello', ...(withFakeDictation('hello', hello) as object) }) }); }, 0);
  }
  addEventListener(type: string, listener: (event: { data: string }) => void): void { this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]); }
  close(): void {}
}
const answer = (url: string, body: { before?: number | null }): unknown => {
  switch (url.split('?')[0]!.split('/').at(-1)) {
    case 'ping': return { build: '', signedIn: true };
    case 'select': return { scopeGen: 4 };
    case 'seen': return { unread: 0 };
    case 'card-draft': return { done: true };
    case 'commands': return { commands: [] };
    case 'conversation-tool-calls': return body.before == null ? { calls: CALLS.slice(5), more: 5 } : { calls: CALLS.slice(0, 5), more: 0 };
    case 'prompt': return end === 'prompt' ? { prompt: { id: 'p', lines: ['Do you want to proceed?', '', '  1. Yes', '  2. Yes, and do not ask again for npm test', '  3. No, and tell Claude what to do differently'], options: [{ key: '1', label: 'Yes', selected: true }, { key: '2', label: 'Yes, and do not ask again for npm test', selected: false }, { key: '3', label: 'No, and tell Claude what to do differently', selected: false }], next: false } } : { prompt: null };
    default: return {};
  }
};
FakeDictation.on = true;
// A browser test speaks through it.
Object.assign(window, { FakeDictation });
startPage(document.getElementById('root')!, {
  fetch: (async (url: string, init?: RequestInit) => new Response(JSON.stringify(answer(url, typeof init?.body === 'string' ? JSON.parse(init.body) : {})), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch,
  linkKinds: LINK_KINDS, EventSource: Source as unknown as typeof EventSource, importPlugin: importFakeDictation, now: Date.now, reload: () => {},
});
