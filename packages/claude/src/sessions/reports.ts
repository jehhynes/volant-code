import type { Session } from '@volant/domain/model';

/** The variable Claude Code sets in its sessions' shells to the ID of the copy that runs. */
export const SESSION_VARIABLE = 'CLAUDE_CODE_SESSION_ID';

/** What Claude's report authorization reads. */
export interface ClaudeReportPorts {
  /** Reads every session's state again, which follows a held process's new ID. */
  readRoster(): Promise<void>;
}

/** Reports of held Claude sessions, told apart by the conversation that runs. */
export class ClaudeReports {
  constructor(private readonly ports: ClaudeReportPorts) {}

  /**
   * Why a report from the conversation `environment` names is refused: a held session follows only its own held process's ID changes, which a
   * roster read adopts, so a report from another conversation asks for one, and a nested `claude` run that inherited the credential never matches.
   */
  authorize(session: Session, environment: Readonly<Record<string, string>>): { refused: string; reread?(): Promise<void> } | null {
    const copy = environment[SESSION_VARIABLE];
    const short = session.id.slice(0, 8);

    if (!copy) {
      return { refused: `This shell has no Claude conversation ID, so the report was not recorded for session ${short}. Run the report command from the session's own Bash or PowerShell tool.` };
    }

    if (session.nativeSessionId === null || session.nativeSessionId === copy) {
      return null;
    }

    return {
      refused: `This report came from Claude conversation ${copy.slice(0, 8)}, which Volant Code does not yet know as session ${short}'s. If you just ran /clear, /branch or /resume, retry in a minute; a nested claude run cannot report for the session.`,
      reread: () => this.ports.readRoster(),
    };
  }
}
