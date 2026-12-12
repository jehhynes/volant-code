/**
 * How the holder closes and frees a node-pty pseudo-terminal on this OS. Closing ends the terminal without killing its program, so the program
 * sees its terminal go and runs its own cleanup: Claude Code ends its shell commands and logs `SessionEnd`. node-pty's `kill` does not do this
 * on Windows: it kills the program first.
 */
export interface PseudoTerminals {
  /** Closes the terminal; false when it offers no close, so the caller ends the process tree instead. */
  close(pty: unknown): boolean;
  /** Whether a terminal is closed only after its program's first output, since a Windows pseudo-console closed before it leaves the program running. */
  closeAfterOutput: boolean;
  /** Frees what node-pty keeps after the program exited, and returns what it freed. */
  release(pty: unknown): Array<'worker' | 'input'>;
}
