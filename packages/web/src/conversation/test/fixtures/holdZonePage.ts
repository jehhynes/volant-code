// The page for holdZone.int.test.ts and holdKey.int.test.ts, bundled for a real browser: the whole page, started as entry.ts starts it, over
// a fake server that opens one work item with a session that takes messages and turns hold-to-talk on. The browser's own touch emulation
// decides whether the button shows; a browser with no speech recognition gets one that never starts, since the layout test only lays the page
// out. Opened with `?speech=fake`, the page gets a recognition the test drives (`window.heard`), and records each message sent (`window.sent`).
// Opened with `?question=1`, the session has a conversation taller than the screen and a question waiting at its end.
import { startPage } from '../../../main.js';
import { LINK_KINDS } from '../../../test/linkKinds.js';

const scope = { kind: 'page', key: 'k', folder: 'D:/w', title: 'Fix it', scopeGen: 3, workItem: { workItemId: 1, title: 'Fix it', sessionId: 's', state: 'idle', conversation: 'full', unread: 0 }, workItemId: 1, cwd: 'D:/w', worktrees: ['D:/w'], sessionFolder: 'D:/w', sessionId: 's' };
const asking = new URLSearchParams(location.search).get('question') === '1';
const question = { shape: 'request', id: 'q1', title: 'Codex asks', kind: 'question', questions: [{ id: 'port', question: 'Port?', options: ['8765', '8799'] }], decisions: [] };
const session = { id: 's', title: 'Task session s', state: 'idle', waitingFor: null, launch: 'L', current: true, conversation: 'full', reason: null, interactions: asking ? [question] : [], modes: { active: ['terminal'] }, background: null, limit: null, context: null };
const row = { workItemId: 1, ticketId: null, title: 'Item 1', priority: null, time: null, ticket: 'gh 1', sourceKind: 'github', url: '', playbook: 'dev:build', links: [], returned: 0, comment: null, mark: null, details: [], stripe: null, dim: false, actions: [], main: null, search: '', opens: [], band: null, history: null };
const hello = {
  key: 'pk',
  groups: [{ key: 'progress', title: 'progress', glyph: '\u{ea70}', empty: null, rows: [row] }],
  header: { notices: [], sources: [], repos: [], schedules: [], autoStart: true, harnesses: [{ id: 'claude', label: 'Claude', icon: 'M1 1h22v22H1z' }] },
  scope,
  sessions: [session],
  items: asking
    ? Array.from({ length: 30 }, (_, ord) => ({ type: 'message', id: `m${ord}`, sessionId: 's', workItemId: 1, at: 1_000 + ord, ord, provisional: false, withdrawn: false, origin: 'typed', text: `Message ${ord}`, delivery: 'sent', error: null }))
    : [],
  more: false,
  state: null,
  artifacts: [],
  settings: { holdToTalk: true },
};

/** The page's event stream: it sends the hello once the page listens. */
class Source {
  readonly listeners = new Map<string, Array<(event: { data: string }) => void>>();

  constructor(readonly url: string) {
    setTimeout(() => {
      for (const listener of this.listeners.get('hello') ?? []) listener({ data: JSON.stringify({ type: 'hello', ...hello }) });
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

const recognizing = window as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown; heard?: (words: string, final: boolean) => void; sent?: unknown[]; listening?: () => number };
/** The bodies of the messages sent. */
const sent: unknown[] = [];

recognizing.sent = sent;

if (new URLSearchParams(location.search).get('speech') === 'fake') {
  /** The recognitions started and not ended; `heard` gives the newest one words. */
  const going: Array<{ onstart: (() => void) | null; onresult: ((event: unknown) => void) | null; onend: (() => void) | null }> = [];

  recognizing.SpeechRecognition = class {
    onstart: (() => void) | null = null;
    onresult: ((event: unknown) => void) | null = null;
    onend: (() => void) | null = null;

    start(): void {
      going.push(this);
      setTimeout(() => this.onstart?.(), 0);
    }

    stop(): void {
      this.abort();
      setTimeout(() => this.onend?.(), 0);
    }

    abort(): void {
      going.splice(going.indexOf(this), 1);
    }
  };
  recognizing.webkitSpeechRecognition = undefined;
  recognizing.heard = (words, final) => going.at(-1)?.onresult?.({ resultIndex: 0, results: [{ isFinal: final, 0: { transcript: words } }] });
  recognizing.listening = () => going.length;
} else if (recognizing.SpeechRecognition === undefined && recognizing.webkitSpeechRecognition === undefined) {
  recognizing.SpeechRecognition = class {
    start(): void {}
    stop(): void {}
    abort(): void {}
  };
}

startPage(document.getElementById('root')!, {
  fetch: (async (url: string, init?: RequestInit) => {
    if (url.split('?')[0]!.endsWith('/send')) sent.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify(answer(url)), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch,
  linkKinds: LINK_KINDS,
  EventSource: Source as unknown as typeof EventSource,
  now: Date.now,
  reload: () => {},
});
