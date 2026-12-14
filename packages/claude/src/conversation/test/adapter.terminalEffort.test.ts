import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResolveGuard } from '@volant/domain/contract/conversation';
import type { Session, Ticket, WorkItem } from '@volant/domain/model';
import { ClaudeConversationAdapter } from '../adapter.js';
import { ClaudeTranscripts } from '../../transcript/file.js';
import { heldRecord } from '../../sessions/record.js';
import { effortTerminal, LEFT, PASTE_EFFORT, RIGHT } from '../../terminal/test/effortTerminal.js';
import { MemoryConversations, RecordingLog, settling } from './fakes.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'claude-terminal-effort-'));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

const session = { id: 's1', workItemId: 1, harness: 'claude', launchId: 'L', state: 'waiting', harnessRecord: heldRecord(true), launched: 'claude-opus-5-5', effort: 'high' } as Session;

/** Claude's adapter over a fake terminal with the effort picker, recording each switch it reports. */
function switching(terminal = effortTerminal()) {
  const conversations = new MemoryConversations();
  const modelSwitched = vi.fn();
  const adapter = new ClaudeConversationAdapter(
    {
      store: {
        sessions: { session: () => session },
        work: { workItem: () => ({ id: 1, ticketId: 1, interactive: true }) as WorkItem, ticket: () => ({ id: 1, source: 'adhoc' }) as Ticket },
        conversations,
      },
      transcripts: new ClaudeTranscripts(join(dir, 'projects')),
      claudeConfig: join(dir, '.claude.json'),
      screen: terminal.snapshot,
      input: { reserve: async () => ({ current: () => true, release: () => {} }), write: (_session, data, rev) => terminal.write(data, rev), cannotType: () => null },
      now: terminal.now,
      sleep: terminal.sleep,
      newId: () => 'id',
      log: () => {},
      sessionLog: (one) => new RecordingLog(conversations, one.id, one.workItemId),
      delivery: settling(conversations),
      modelSwitched,
    },
    () => {},
  );
  const guard: ResolveGuard = { check: () => null, reserve: async () => ({ current: () => true, release: () => {} }) };

  return { adapter, modelSwitched, guard };
}

describe("a terminal session's effort switch through Claude's adapter (M196)", () => {
  it('switches the effort in place through the picker and reports it, so the session records it for the chip and a resume', async () => {
    const terminal = effortTerminal();
    const t = switching(terminal);

    expect(t.adapter.models.switches(session)).toEqual({ model: true, effort: true, speed: false, restarts: true });
    expect(await t.adapter.models.switch(session, { effort: 'xhigh' }, t.guard)).toBe('confirmed');
    expect(terminal.written).toEqual([PASTE_EFFORT, '\r', LEFT, LEFT, LEFT, LEFT, RIGHT, RIGHT, RIGHT, 's']);
    expect(t.modelSwitched).toHaveBeenCalledWith('s1', 'L', { effort: 'xhigh' }, null);
  });

  it('reports nothing for a refused switch, and never types a model switch', async () => {
    const terminal = effortTerminal({ ignores: ['s'] });
    const t = switching(terminal);

    await expect(t.adapter.models.switch(session, { effort: 'low' }, t.guard)).rejects.toThrow('Claude Code did not confirm low effort');
    await expect(t.adapter.models.switch(session, { model: { requested: { id: 'sonnet' }, id: 'claude-sonnet-5-5' } }, t.guard)).rejects.toThrow('A terminal session switches only its effort in place.');
    expect(t.modelSwitched).not.toHaveBeenCalled();
  });
});
