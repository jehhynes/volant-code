// A Codex thread's tool calls as the conversation counts and lists them: one label per app-server tool item, named as the handoff names
// them, each after the message or reply before it (`after`).
import type { RecordCall } from '@volant/domain/contract/conversation';
import { toolTarget } from '@volant/domain/conversation/handoff';
import { isStageReport, isVolantCommand, toolLabel } from '@volant/domain/conversation/tools';
import { object } from '../app-server/appServer.js';
import type { Json } from '../app-server/appServer.js';
import { items } from '../app-server/appServerRunner.js';

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/**
 * The label of an app-server item that is a tool call the thread's agent made (`commandExecution`, `fileChange`, `mcpToolCall`,
 * `dynamicToolCall`, `webSearch`, `imageView`, or a `subAgentActivity` that started a subagent); null for any other item, a command the
 * operator ran in the terminal's shell (`userShell`) and Volant Code's own report and session commands.
 */
export function codexToolLabel(item: Json): string | null {
  switch (item['type']) {
    case 'commandExecution': {
      const command = text(item['command']);

      if (item['source'] === 'userShell' || isVolantCommand(command)) return null;
      // The parsed commands name the script without the shell that runs it, as `pwsh -Command '…'`.
      const actions = (Array.isArray(item['commandActions']) ? item['commandActions'].map(object) : []).map((action) => text(action['command'])).filter((one) => one !== '');

      return toolLabel('Shell', actions.length > 0 ? actions.join('; ') : command);
    }

    case 'fileChange': {
      const changes = (Array.isArray(item['changes']) ? item['changes'].map(object) : []).map((change) => `${text(object(change['kind'])['type']) || 'update'} ${text(change['path'])}`);

      return toolLabel('Patch', changes.join(', '), true);
    }

    case 'mcpToolCall':
      return toolLabel(`${text(item['server']) || 'mcp'}.${text(item['tool']) || 'tool'}`, toolTarget(item['arguments']));

    case 'dynamicToolCall':
      return toolLabel([text(item['namespace']), text(item['tool']) || 'tool'].filter(Boolean).join('.'), toolTarget(item['arguments']));

    case 'webSearch': {
      const action = object(item['action']);

      return toolLabel('Web search', text(item['query']) || text(action['query']) || text(action['url']));
    }

    case 'imageView':
      return toolLabel('View image', text(item['path']).replace(/^file:\/\/\/?/, ''), true);

    case 'subAgentActivity':
      return item['kind'] === 'started' ? toolLabel('Subagent', text(item['agentPath'])) : null;

    default:
      return null;
  }
}

/** Whether an item is one of the conversation's entries, the messages and replies the adapter writes, which the calls after them follow. */
function isEntry(item: Json): boolean {
  return typeof item['id'] === 'string' && (item['type'] === 'userMessage' || (item['type'] === 'agentMessage' && typeof item['text'] === 'string'));
}

/** The tool calls of a thread's turns in item order, each after the entry before it, with `stage` reports; a call before any entry is left out. */
export function codexCalls(turns: readonly Json[]): RecordCall[] {
  const calls: RecordCall[] = [];
  let after: string | null = null;

  for (const turn of turns) {
    const started = Number(turn['startedAt'] ?? 0) * 1_000;

    for (const item of items(turn)) {
      if (isEntry(item)) {
        after = String(item['id']);
        continue;
      }

      const at = typeof item['startedAtMs'] === 'number' ? item['startedAtMs'] : typeof item['completedAtMs'] === 'number' ? item['completedAtMs'] : started;
      const stage = item['type'] === 'commandExecution' && isStageReport(text(item['command']));
      const label = codexToolLabel(item);

      if (after === null || typeof item['id'] !== 'string') continue;
      if (label !== null) calls.push({ after, at, label });
      if (stage) calls.push({ after, at, label: '', stage: true });
    }
  }

  return calls;
}
