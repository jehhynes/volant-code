import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { writeWorkspaceFile } from './access/workspaces.js';
import type { CodeWindow } from './access/workspaces.js';
import { linuxOpener } from './launch/linux.js';
import { macOpener } from './launch/macos.js';
import type { Opener } from './launch/opener.js';
import { windowsOpener } from './launch/windows.js';

/** What the server starts on this computer for the web page; each throws when it cannot start. */
export interface Launcher {
  /** Opens an http or https URL in the default browser. */
  openUrl(url: string): void;
  /**
   * Opens a work item's window in VS Code, which brings forward the window already on it: writes its workspace file when its text changed, then
   * starts VS Code on the file, or on the folder of a window without one. Returns a workspace write failure before launch,
   * and rejects when VS Code does not start.
   */
  openCode(window: CodeWindow): void | WorkspaceNotWritten | Promise<void | WorkspaceNotWritten>;
}

/** Why Open in VS Code did not start VS Code: its workspace file could not be written. */
export interface WorkspaceNotWritten {
  message: string;
  cause: unknown;
}

/** How a launcher starts a program: detached, with no shell, so no argument is read by one. */
export type Start = (file: string, args: string[], env: NodeJS.ProcessEnv) => void;

/** Waits for a program to start, so one that cannot start returns its error to the page. */
const startAndWait = (file: string, args: string[], env: NodeJS.ProcessEnv): Promise<void> => new Promise((resolve, reject) => {
  const child = spawn(file, args, { detached: true, stdio: 'ignore', env, shell: false });
  child.once('spawn', () => resolve());
  child.once('error', reject);
  child.unref();
});

const start: Start = (file, args, env) => {
  const child = spawn(file, args, { detached: true, stdio: 'ignore', env, shell: false });

  // A program that cannot start fails after spawn returns; the launcher has already answered.
  child.on('error', () => {});
  child.unref();
};

/** This platform's opener: Windows', macOS's, and elsewhere Linux's. */
export function opener(platform: NodeJS.Platform = process.platform): Opener {
  return platform === 'win32' ? windowsOpener : platform === 'darwin' ? macOpener : linuxOpener;
}

/** The command that opens a URL in the default browser (`Opener.browserCommand`). */
export function browserCommand(url: string, platform: NodeJS.Platform = process.platform): { file: string; args: string[] } {
  return opener(platform).browserCommand(url);
}

/** The environment a launched program gets: the server's, without the Electron and VS Code variables that would make VS Code run as Node. */
export function launchEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !/^(ELECTRON_|VSCODE_)/i.test(name)));
}

/** The VS Code that Open in VS Code starts (`Opener.codeExecutable`). Throws when there is none. */
export function codeExecutable(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, exists: (path: string) => boolean = existsSync): string {
  return opener(platform).codeExecutable(env, exists);
}

/** The launcher that starts real programs; `run` replaces how in tests. */
export function launcher(run: Start = start, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, exists: (path: string) => boolean = existsSync): Launcher {
  // What each window's workspace file holds, so it is written only when it changed.
  const written = new Map<string, string>();
  const os = opener(platform);

  return {
    async openCode(window) {
      try {
        writeWorkspaceFile(window, written);
      } catch (error) {
        return { message: `The workspace file was not written: ${(error as Error).message}`, cause: error };
      }

      const target = window.file ?? window.folders[0]!;
      const executable = os.codeExecutable(env, exists);

      // A Code.exe that is found but cannot run fails only after spawn returns, so the real launcher waits for it to start.
      if (run === start) await startAndWait(executable, [target], launchEnvironment(env));
      else run(executable, [target], launchEnvironment(env));
    },
    openUrl(url) {
      if (!/^https?:\/\//i.test(url)) {
        throw new Error('Only an http or https URL opens.');
      }

      const { file, args } = os.browserCommand(url);

      run(file, args, launchEnvironment(env));
    },
  };
}
