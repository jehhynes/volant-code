import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * The variables that keep a Volant Code server started for a test or a check, with `home` as its `--home`, away from the operator's harnesses:
 * Claude's and Codex's configuration folders in `home`, and places where detection cannot find the operator's own programs. Past PATH, which the
 * caller keeps free of them, it looks under the user's home folder, and on Windows in `%APPDATA%\npm` and `%LOCALAPPDATA%\agy\bin` too, so each of
 * these points into `home`, with git's global configuration file kept. A real Claude found there has its model written to the test's settings.json.
 */
export function isolatedHarnesses(home, platform = process.platform) {
  return {
    CLAUDE_CONFIG_DIR: join(home, '.claude'),
    CODEX_HOME: join(home, '.codex'),
    ...(platform === 'win32'
      ? { USERPROFILE: join(home, 'os-home'), APPDATA: join(home, 'app-data'), LOCALAPPDATA: join(home, 'local-app-data') }
      : { HOME: join(home, 'os-home') }),
    GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL ?? join(homedir(), '.gitconfig'),
  };
}
