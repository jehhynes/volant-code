// The page for holdZone.int.test.ts and holdKey.int.test.ts, bundled for a real browser: the whole page, started as entry.ts starts it, over
// a fake server that opens one work item with a session that takes messages and turns hold-to-talk on. The browser's own touch emulation
// decides whether the button shows. The page dictates with a fake plugin the test drives (`window.heard`), and records each message sent
// (`window.sent`).
// Opened with `?question=1`, the session has a conversation taller than the screen and a question waiting at its end.
// Opened with `?question=earlier`, the question waits in a reply before the messages the page holds, so the questions chip shows.
import { startPage } from '../../../main.js';
import { FakeDictation, importFakeDictation, withFakeDictation } from '../../../test/fakeDictation.js';
import { LINK_KINDS } from '../../../test/linkKinds.js';

FakeDictation.on = true;

const scope = { kind: 'page', key: 'k', folder: 'D:/w', title: 'Fix it', scopeGen: 3, workItem: { workItemId: 1, title: 'Fix it', sessionId: 's', state: 'idle', conversation: 'full', unread: 0 }, workItemId: 1, cwd: 'D:/w', worktrees: ['D:/w'], sessionFolder: 'D:/w', sessionId: 's' };
const asked = new URLSearchParams(location.search).get('question');
const asking = asked === '1';
const question = { shape: 'request', id: 'q1', title: 'Codex asks', kind: 'question', questions: [{ id: 'port', question: 'Port?', options: ['8765', '8799'] }], decisions: [] };
const session = { id: 's', title: 'Task session s', state: 'idle', waitingFor: null, launch: 'L', current: true, conversation: 'full', reason: null, interactions: asking ? [question] : [], modes: { active: ['terminal'] }, background: null, limit: null, context: null };
const row = { workItemId: 1, ticketId: null, title: 'Item 1', priority: null, time: null, ticket: 'gh 1', sourceKind: 'github', url: '', playbook: 'dev:build', links: [], returned: 0, comment: null, mark: null, details: [], stripe: null, dim: false, actions: [], main: null, search: '', opens: [], band: null, history: null };
const hello = {
  key: 'pk',
  groups: [{ key: 'progress', title: 'progress', glyph: '\u{ea70}', empty: null, rows: [row] }],
  header: { notices: [], sources: [], repos: [], schedules: [], autoStart: true, harnesses: [{ id: 'claude', label: 'Claude', icon: 'M1 1h22v22H1z' }] },
  scope,
  sessions: [session],
  items: asked !== null
    ? Array.from({ length: 30 }, (_, ord) => ({ type: 'message', id: `m${ord}`, sessionId: 's', workItemId: 1, at: 1_000 + ord, ord, provisional: false, withdrawn: false, origin: 'typed', text: `Message ${ord}`, delivery: 'sent', error: null }))
    : [],
  more: false,
  ...(asked === 'earlier' ? { questions: { sessionId: 's', open: 1, oldest: 'reply:r0', cards: [], carried: [], answers: {}, drafts: {} } } : {}),
  state: null,
  artifacts: [],
  settings: { holdToTalk: true },
};

/** The page's event stream: it sends the hello once the page listens. */
class Source {
  readonly listeners = new Map<string, Array<(event: { data: string }) => void>>();

  constructor(readonly url: string) {
    setTimeout(() => {
      for (const listener of this.listeners.get('hello') ?? []) listener({ data: JSON.stringify({ type: 'hello', ...(withFakeDictation('hello', hello) as object) }) });
    }, 0);
  }

  addEventListener(type: string, listener: (event: { data: string }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  close(): void {}
}

/** Each command's answer: what the page needs to show the work item, and nothing kept. */
const answer = (url: string): unknown => {
  switch (url.split('?')[0]!.split('/').at(-1)) {
    case 'ping':
      return { build: '', signedIn: true };
    case 'select':
      return { scopeGen: 4 };
    case 'seen':
      return { unread: 0 };
    case 'commands':
      return { commands: [] };
    case 'prompt':
      return { prompt: null };
    case 'send':
      return { message: { type: 'message', id: `m${sent.length}`, sessionId: 's', workItemId: 1, at: 2_000, ord: 100, provisional: true, withdrawn: false, origin: 'typed', text: '', delivery: 'open', error: null } };
    default:
      return {};
  }
};

const driven = window as { heard?: (words: string, final: boolean) => void; sent?: unknown[]; listening?: () => number };
/** The bodies of the messages sent. */
const sent: unknown[] = [];
/** The dictations started and not ended: each listens at once, and ends once stopped. */
const going = (): FakeDictation[] => {
  const live = FakeDictation.made.filter((one) => !one.aborted && !ended.has(one));

  for (const one of live) {
    if (one.stopped) {
      ended.add(one);
      one.end();
    } else {
      one.listen();
    }
  }

  return live.filter((one) => !one.stopped);
};
const ended = new Set<FakeDictation>();

driven.sent = sent;
driven.heard = (words, final) => going().at(-1)?.hear([words, final]);
driven.listening = () => going().length;
setInterval(going, 5);

startPage(document.getElementById('root')!, {
  fetch: (async (url: string, init?: RequestInit) => {
    if (url.split('?')[0]!.endsWith('/send')) sent.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify(answer(url)), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch,
  linkKinds: LINK_KINDS,
  EventSource: Source as unknown as typeof EventSource,
  importPlugin: importFakeDictation,
  now: Date.now,
  reload: () => {},
});
