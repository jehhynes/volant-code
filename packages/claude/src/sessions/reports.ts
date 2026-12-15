import type { Session } from '@volant/domain/model';

/** The variable Claude Code sets in its sessions' shells to the ID of the copy that runs. */
export const SESSION_VARIABLE = 'CLAUDE_CODE_SESSION_ID';

/** What Claude's report authorization reads. */
export interface ClaudeReportPorts {
  /** Reads every session's state again, which follows a held process's new ID. */
  readRoster(): Promise<void>;
}

/** Reports of held Claude sessions, told apart by the copy that runs. */
export class ClaudeReports {
  constructor(private readonly ports: ClaudeReportPorts) {}

  /**
   * Why a report from the copy `environment` names is refused: a held session follows only its own held process's ID changes, which a roster read
   * adopts, so a report from another copy starts one and is refused.
   */
  authorize(session: Session, environment: Readonly<Record<string, string>>): string | null {
    const copy = environment[SESSION_VARIABLE];

    if (!copy || session.nativeSessionId === null || session.nativeSessionId === copy) {
      return null;
    }

    void this.ports.readRoster();

    return `Session ${copy.slice(0, 8)} is not the session Volant Code started, so the report was not recorded.`;
  }
}
