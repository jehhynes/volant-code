import type { Ignored } from '@volant/core/shapes';

/**
 * The transcript shapes Volant Code reads: a line's `type`, with its `subtype` for a `system` line, its `attachment.type` for an attachment
 * and its `operation` for a queue line. The conversation, the context meter, the limit, the turn and the titles each read some of them.
 */
export const TRANSCRIPT_READ: ReadonlySet<string> = new Set([
  'user',
  'assistant',
  'queue-operation/enqueue',
  'attachment/queued_command',
  'attachment/skill_listing',
  'system/compact_boundary',
  'system/stop_hook_summary',
  'system/turn_duration',
  'system/informational',
  'custom-title',
  'ai-title',
]);

const CONTEXT = 'Context Claude Code gives the model, which the conversation does not show.';
const BOOKKEEPING = 'Claude Code’s own bookkeeping.';

/** The transcript shapes Volant Code does not read, each with why. */
export const TRANSCRIPT_IGNORED: Ignored = {
  'queue-operation/dequeue': 'The received line, not the dequeue, places a queued message.',
  'queue-operation/remove': 'Not read yet: a queued message taken back or dropped.',
  'queue-operation/popAll': 'Not read yet: queued messages taken back into the input box.',
  'system/api_error': 'Not shown yet: Claude’s API retries.',
  'system/local_command': 'Not shown yet: a slash command’s output.',
  'system/agents_killed': 'Not shown yet: background agents stopped.',
  'system/scheduled_task_fire': 'A scheduled task’s prompt, which its turn shows.',
  'attachment/agent_ask_notice': CONTEXT,
  'attachment/agent_listing_delta': CONTEXT,
  'attachment/async_hook_response': CONTEXT,
  'attachment/auto_mode': CONTEXT,
  'attachment/auto_mode_rules': CONTEXT,
  'attachment/command_permissions': CONTEXT,
  'attachment/compact_file_reference': CONTEXT,
  'attachment/credential_org': CONTEXT,
  'attachment/critical_system_reminder': CONTEXT,
  'attachment/date': CONTEXT,
  'attachment/deferred_tools_delta': CONTEXT,
  'attachment/deferred_tools_record': CONTEXT,
  'attachment/edited_text_file': CONTEXT,
  'attachment/environment': CONTEXT,
  'attachment/file': CONTEXT,
  'attachment/hook_additional_context': CONTEXT,
  'attachment/hook_cancelled': CONTEXT,
  'attachment/hook_permission_decision': CONTEXT,
  'attachment/hook_success': CONTEXT,
  'attachment/instructions': CONTEXT,
  'attachment/invoked_skills': CONTEXT,
  'attachment/mcp_instructions_delta': CONTEXT,
  'attachment/model': CONTEXT,
  'attachment/nested_memory': CONTEXT,
  'attachment/plan_mode': CONTEXT,
  'attachment/poll_events': CONTEXT,
  'attachment/prompt_snapshot': CONTEXT,
  'attachment/read_truncation_notice': CONTEXT,
  'attachment/remote_session_change': CONTEXT,
  'attachment/repl_mcp_needs_auth': CONTEXT,
  'attachment/repl_mcp_servers': CONTEXT,
  'attachment/session_context': CONTEXT,
  'attachment/session_cron_carry': CONTEXT,
  'attachment/silent_turn_reminder': CONTEXT,
  'attachment/skill_mention': CONTEXT,
  'attachment/task_status': CONTEXT,
  'attachment/thinking_drop': CONTEXT,
  'attachment/total_tokens_reminder': CONTEXT,
  'permission-mode': 'Not read yet: the session’s permission mode after a change.',
  mode: BOOKKEEPING,
  'cost-state': 'Cost is not a product value.',
  'last-prompt': BOOKKEEPING,
  'pr-link': BOOKKEEPING,
  'agent-name': BOOKKEEPING,
  summary: 'An older Claude Code’s summary title; the session has its own name.',
  'file-history-snapshot': BOOKKEEPING,
  'file-history-delta': BOOKKEEPING,
  'api-request': BOOKKEEPING,
  'api-request-blob': BOOKKEEPING,
  'api-request-route': BOOKKEEPING,
  'api-request-shape': BOOKKEEPING,
  'session-owner': BOOKKEEPING,
  'atis-latch': BOOKKEEPING,
  'data-flow-incomplete': BOOKKEEPING,
  'data-flow-records': BOOKKEEPING,
  'tools-used': BOOKKEEPING,
  'repl-mode': BOOKKEEPING,
  'derived-from': BOOKKEEPING,
  'artifact-autoreact-ledger': BOOKKEEPING,
};

/** A transcript line's shape as `TRANSCRIPT_READ` names it. */
export function transcriptShape(raw: Record<string, unknown>): string {
  const attachment = raw['attachment'];
  const sub = raw['type'] === 'system' ? raw['subtype'] : raw['type'] === 'queue-operation' ? raw['operation'] : raw['type'] === 'attachment' && typeof attachment === 'object' && attachment !== null ? (attachment as Record<string, unknown>)['type'] : undefined;

  return sub === undefined ? String(raw['type']) : `${String(raw['type'])}/${String(sub)}`;
}
