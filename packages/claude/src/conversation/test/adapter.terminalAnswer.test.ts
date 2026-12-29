import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResolveGuard } from '@volant/domain/contract/conversation';
import type { Session, Ticket, WorkItem } from '@volant/domain/model';
import { NotWritten } from '@volant/domain/harnesses/sessionWrites';
import { ClaudeConversationAdapter } from '../adapter.js';
import { ClaudeTranscripts } from '../../transcript/file.js';
import { heldRecord } from '../../sessions/record.js';
import type { TerminalPermissions } from '../../terminal/permissions.js';
import { MemoryConversations, RecordingLog, settling } from './fakes.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'claude-terminal-answer-'));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

const session = { id: 's1', workItemId: 1, harness: 'claude', launchId: 'L', state: 'waiting', harnessRecord: heldRecord(true) } as Session;

/**
 * Claude's adapter over a tracker whose claimed answer is two steps on the prompt P, and a screen that shows each step's letter once the holder
 * took it at the screen's revision; `stall` makes the second step not show.
 */
function answering(options: { stall?: boolean; prompt?: string; refuseAfter?: number } = {}) {
  const conversations = new MemoryConversations();
  let rows = 'dialog';
  let rev = 3;
  const written: Array<[string, number | undefined]> = [];
  const wrote = vi.fn();
  let clock = 1_000;
  const tracker = {
    listen: () => {},
    cards: () => [],
    blocker: () => null,
    answer: vi.fn(async () => ({ promptId: 'P', steps: ['a', 'b'].map((data) => ({ data, took: (shown: readonly string[]) => shown.join('').endsWith(data) })), wrote })),
    screen: async () => ({ rows: [rows], rev, keyAt: null, promptId: options.prompt ?? 'P' }),
  } as unknown as TerminalPermissions;
  const adapter = new ClaudeConversationAdapter(
    {
      store: {
        sessions: { session: () => session },
        work: { workItem: () => ({ id: 1, ticketId: 1, playbook: null }) as WorkItem, ticket: () => ({ id: 1, source: 'adhoc' }) as Ticket },
        conversations,
      },
      transcripts: new ClaudeTranscripts(join(dir, 'projects')),
      claudeConfig: join(dir, '.claude.json'),
      screen: async () => null,
      input: {
        reserve: async () => ({ current: () => true, release: () => {} }),
        write: async (_session, data, ifRev) => {
          if (ifRev !== rev) throw new NotWritten('refused');
          written.push([data, ifRev]);
          if (!(options.stall === true && data === 'b')) rows += data;
          rev++;
          return { rev };
        },
        cannotType: () => null,
      },
      now: () => clock,
      // Each wait for a step to show moves the clock, so a step that never shows stops at its deadline.
      sleep: async (ms) => {
        clock += ms;
      },
      newId: () => 'id',
      log: () => {},
      sessionLog: (one) => new RecordingLog(conversations, one.id, one.workItemId),
      delivery: settling(conversations),
      terminalPermissions: tracker,
    },
    () => {},
  );
  // The server's check, which refuses once the page moved after `refuseAfter` writes.
  const guard: ResolveGuard = { check: () => (options.refuseAfter !== undefined && written.length >= options.refuseAfter ? 'The page now shows another conversation.' : null), reserve: async () => ({ current: () => true, release: () => {} }) };

  return { adapter, tracker, written, wrote, guard };
}

describe("a terminal permission answer through Claude's adapter (design §6.2)", () => {
  it("puts the operator's words on one line, writes each step at the revision it was seen on, and reports it confirmed", async () => {
    const t = answering();

    await t.adapter.permissions!.answer(session, 'L:1', { decision: 'd4', reason: 'Use pnpm.\n\tIt is faster.' }, 'Phone', t.guard);
    expect(t.tracker.answer).toHaveBeenCalledWith(session, 'L:1', { decision: 'd4', reason: 'Use pnpm. It is faster.' }, 'Phone', expect.any(Function));
    expect(t.written).toEqual([['a', 3], ['b', 4]]);
    expect(t.wrote.mock.calls).toEqual([['confirmed']]);
  });

  it('refuses words with a control character as typed, before anything is claimed or written', async () => {
    const t = answering();

    await expect(t.adapter.permissions!.answer(session, 'L:1', { decision: 'd4', reason: 'one\u000b\ttwo' }, 'Phone', t.guard)).rejects.toThrow('The reason contains a control character.');
    expect(t.tracker.answer).not.toHaveBeenCalled();
    expect(t.written).toEqual([]);
  });

  it('stops once the server check refuses after a key, writing no more, and reports it partial once', async () => {
    const t = answering({ refuseAfter: 1 });

    await expect(t.adapter.permissions!.answer(session, 'L:1', { decision: 'd1' }, 'Phone', t.guard)).rejects.toThrow("Volant Code's answer stopped partway. Finish the answer in the Console.");
    expect(t.written).toEqual([['a', 3]]);
    expect(t.wrote.mock.calls).toEqual([['partial']]);
  });

  it('refuses with why when the keys stopped partway or never started, and reports that outcome', async () => {
    const stalled = answering({ stall: true });

    await expect(stalled.adapter.permissions!.answer(session, 'L:1', { decision: 'd1' }, 'Phone', stalled.guard)).rejects.toThrow("Volant Code's answer stopped partway. Finish the answer in the Console.");
    expect(stalled.wrote.mock.calls).toEqual([['partial']]);

    const elsewhere = answering({ prompt: 'Q' });

    await expect(elsewhere.adapter.permissions!.answer(session, 'L:1', { decision: 'd1' }, 'Phone', elsewhere.guard)).rejects.toThrow('The terminal now shows something else. Answer in the terminal, or try again here.');
    expect(elsewhere.written).toEqual([]);
    expect(elsewhere.wrote.mock.calls).toEqual([['none']]);
  });
});
