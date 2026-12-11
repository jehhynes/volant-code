// Points each stored approval's draft from before drafts were artifacts, a file path, at that file's artifact, once.
import type { LogLevel } from '@volant/domain/contract/log';
import type { Store } from '../db/store.js';
import { isArtifactName } from './artifacts.js';

export interface DraftArtifactsDeps {
  work: Pick<Store['work'], 'draftedApprovals' | 'setApproval'>;
  sessions: Pick<Store['sessions'], 'sessionsFor'>;
  /** The name of the work item's artifact at `path`, with its session's folder `cwd`, or why it is none (`ConversationService.artifactNamed`). */
  artifactNamed(workItemId: number, cwd: string | null, path: string): { name: string } | { why: string };
  log(line: string, level?: LogLevel): void;
}

/**
 * Names each approval's draft that is still a file path by its artifact, with the folder of its work item's latest session: one in the artifact
 * folder, or an external artifact at the file's path. No file is copied or changed. A draft whose file is gone stays a path, which Open report
 * opens in a file tab, and is tried again at the next start. Whether it named any.
 */
export function draftArtifacts({ work, sessions, artifactNamed, log }: DraftArtifactsDeps): boolean {
  let named = false;

  for (const approval of work.draftedApprovals()) {
    const draft = approval.draft!;

    if (isArtifactName(draft)) {
      continue;
    }

    const artifact = artifactNamed(approval.workItemId, sessions.sessionsFor(approval.workItemId).at(-1)?.cwd || null, draft);

    if ('why' in artifact) {
      log(`work item ${approval.workItemId}: approval draft ${draft} is not an artifact: ${artifact.why}`, 'info');
      continue;
    }

    work.setApproval({ ...approval, draft: artifact.name });
    log(`work item ${approval.workItemId}: approval draft ${draft} is now the artifact ${artifact.name}`, 'info');
    named = true;
  }

  return named;
}
