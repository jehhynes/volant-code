import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * The variables that keep a Volant Code server started for a test or a check, with `home` as its `--home`, away from the operator's harness
 * configuration: Claude's and Codex's configuration folders in `home`, and a place where detection cannot find the operator's Antigravity (`agy`),
 * whose hooks file, `~/.gemini/config/hooks.json`, no variable moves. Past PATH, which the caller keeps free of `agy`, detection looks in
 * `%LOCALAPPDATA%\agy\bin` on Windows, so `LOCALAPPDATA` points into `home`, and in `~/.local/bin` elsewhere, so `HOME` does, with git's global
 * configuration file kept.
 */
export function isolatedHarnesses(home, platform = process.platform) {
  return {
    CLAUDE_CONFIG_DIR: join(home, '.claude'),
    CODEX_HOME: join(home, '.codex'),
    ...(platform === 'win32'
      ? { LOCALAPPDATA: join(home, 'local-app-data') }
      : { HOME: join(home, 'os-home'), GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL ?? join(homedir(), '.gitconfig') }),
  };
}
