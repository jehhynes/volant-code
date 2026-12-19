import { adhocInsert, nextAdhocKey } from '@volant/domain/transitions/adhoc';
import type { Harness } from '@volant/domain/model';
import type { ModelRef } from '@volant/shared/models';
import type { WorkQueries } from '../db/work.js';

/** What a typed prompt, which New session replaced, wrote: its prompt, folder and choices, and whether it was queued to start. */
export interface LegacyPrompt {
  prompt: string;
  repoRoot: string;
  /** Queued to start; otherwise it waits `unstarted` for Start. */
  start?: boolean;
  project?: string;
  harness?: Harness;
  model?: ModelRef;
}

/**
 * Writes the ad-hoc ticket and work item a typed prompt made before New session replaced it, as a database kept from then holds one, titled by
 * its prompt's first line. The flow starts a queued one at its next event. Returns the work item's ID.
 */
export function legacyPrompt(work: Pick<WorkQueries, 'adhocKeys' | 'insertTicket' | 'insertWorkItem' | 'updateWorkItem'>, legacy: LegacyPrompt, now: number): number {
  const { prompt, repoRoot, start = false, project = '', harness, model } = legacy;
  const insert = adhocInsert(nextAdhocKey(work.adhocKeys()), { project, prompt, title: prompt.trim().split(/\r?\n/, 1)[0]!.trim(), repoRoot, harness }, now);
  const ticket = work.insertTicket(insert.ticket);
  const item = work.insertWorkItem({ ticketId: ticket.id, ...insert.item, status: start ? 'queued' : 'unstarted', queuedAt: start ? now : null, runStartedAt: start ? now : null });

  if (model !== undefined) {
    work.updateWorkItem(item.id, { model });
  }

  return item.id;
}

/** `legacyPrompt` in a server's store, then the tick a status change sends, which starts a queued one and builds the views again. */
export function sendLegacyPrompt(store: { work: Parameters<typeof legacyPrompt>[0] }, flow: { send(event: { type: 'tick' }): unknown }, legacy: LegacyPrompt, now = Date.now()): number {
  const id = legacyPrompt(store.work, legacy, now);

  flow.send({ type: 'tick' });
  return id;
}
