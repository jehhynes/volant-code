import { describe, expect, it } from 'vitest';
import { stableNode } from '../runtime.js';

describe('stableNode', () => {
  it.each([
    ['/opt/homebrew/Cellar/node/26.15.1_2/bin/node', '/opt/homebrew/opt/node/bin/node'],
    ['/usr/local/Cellar/node/26.15.1/bin/node', '/usr/local/opt/node/bin/node'],
    ['/home/linuxbrew/.linuxbrew/Cellar/node@24/24.9.0/bin/node', '/home/linuxbrew/.linuxbrew/opt/node@24/bin/node'],
  ])("answers Homebrew's stable path for %s", (execPath, stable) => {
    expect(stableNode(execPath, (path) => path === stable)).toBe(stable);
  });

  it("keeps Homebrew's versioned path when the stable path does not exist", () => {
    expect(stableNode('/opt/homebrew/Cellar/node/26.15.1/bin/node', () => false)).toBe('/opt/homebrew/Cellar/node/26.15.1/bin/node');
  });

  it.each(['/usr/bin/node', '/Users/me/.nvm/versions/node/v26.15.1/bin/node', 'C:\\Program Files\\nodejs\\node.exe'])('keeps %s, which Homebrew did not install', (execPath) => {
    expect(stableNode(execPath, () => true)).toBe(execPath);
  });
});
