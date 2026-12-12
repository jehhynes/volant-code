/** How this computer opens a URL in the default browser and finds the VS Code that Open in VS Code starts; one implementation per OS. */
export interface Opener {
  /** The program and arguments that open `url`, run with no shell. */
  browserCommand(url: string): { file: string; args: string[] };
  /** The VS Code executable to start; throws when there is none. */
  codeExecutable(env: NodeJS.ProcessEnv, exists: (path: string) => boolean): string;
}

/** The folders of PATH, by either spelling of its name, split at `delimiter`. */
export function pathFolders(env: NodeJS.ProcessEnv, delimiter: string): string[] {
  return (env['PATH'] ?? env['Path'] ?? '').split(delimiter).filter((folder) => folder !== '');
}
