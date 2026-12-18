import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResolveGuard } from '@volant/domain/contract/conversation';
import type { Session, Ticket, WorkItem } from '@volant/domain/model';
import { ClaudeConversationAdapter } from '../adapter.js';
import { ClaudeTranscripts } from '../../transcript/file.js';
import { heldRecord } from '../../sessions/record.js';
import { projectSlug } from '../../sessions/transcript.js';
import { commandTerminal, paste } from '../../terminal/test/commandTerminal.js';
import { MemoryConversations, RecordingLog, settling } from './fakes.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'claude-terminal-switch-'));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

const session = { id: 's1', workItemId: 1, harness: 'claude', launchId: 'L', state: 'waiting', harnessRecord: heldRecord(true), launched: 'claude-opus-5-5', effort: 'high', cwd: '/home/operator/repo', nativeSessionId: 'n1' } as Session;

/** Where the adapter finds the session's transcript. */
const at = (): string => join(dir, 'projects', projectSlug(session.cwd), 'n1.jsonl');

/** Claude's adapter over a fake terminal that takes typed commands, recording each switch it reports. */
function switching(terminal = commandTerminal({ path: at() })) {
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

const sonnet = { requested: { id: 'sonnet' }, id: 'claude-sonnet-5-5' };

describe("a terminal session's model and effort switch through Claude's adapter", () => {
  it('switches in place by typing /model then /effort, and reports both, so the session records them for the chip and a resume', async () => {
    const terminal = commandTerminal({ path: at(), asks: {} });
    const t = switching(terminal);

    expect(t.adapter.models.switches(session)).toEqual({ model: true, effort: true, speed: false });
    await t.adapter.models.switch!(session, { model: sonnet, effort: 'xhigh' }, t.guard);
    expect(terminal.written).toEqual([paste('/model claude-sonnet-5-5'), '\r', '\r', paste('/effort xhigh'), '\r']);
    expect(t.modelSwitched).toHaveBeenCalledWith('s1', 'L', { model: sonnet, effort: 'xhigh' }, null);
  });

  it('reports the model alone where the effort did not take, and nothing where the model did not', async () => {
    const half = switching(commandTerminal({ path: at(), replies: { '/effort low': 'Unknown option: low' } }));

    await expect(half.adapter.models.switch!(session, { model: sonnet, effort: 'low' }, half.guard)).rejects.toThrow('Claude Code answered /effort low with "Unknown option: low"');
    expect(half.modelSwitched).toHaveBeenCalledWith('s1', 'L', { model: sonnet }, null);

    const none = switching(commandTerminal({ path: at(), replies: { '/model claude-sonnet-5-5': 'API error: 400 · model not changed' } }));

    await expect(none.adapter.models.switch!(session, { model: sonnet }, none.guard)).rejects.toThrow('model not changed');
    expect(none.modelSwitched).not.toHaveBeenCalled();
  });
});
