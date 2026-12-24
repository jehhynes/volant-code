import { describe, expect, it } from 'vitest';
import { claudeModel, claudeWindow } from '../window.js';

describe('claudeModel', () => {
  it("knows Claude Code's windows by canonical ID, through dates, harness prefixes and the [1m] suffix, and no other model", () => {
    expect(claudeModel('claude-opus-5-5')).toEqual({ window: 1_000_000, long: 1_000_000 });
    expect(claudeModel('claude-sonnet-4-5-20250929')?.window).toBe(200_000);
    expect(claudeModel('us.anthropic.claude-sonnet-4-5-20250929-v1:0')?.window).toBe(200_000);
    expect(claudeModel('claude-sonnet-4-6[1m]')?.window).toBe(1_000_000);
    // The suffix does not lengthen a model with no long window.
    expect(claudeModel('claude-opus-4-1[1m]')?.window).toBe(200_000);
    expect(claudeModel('gpt-5')).toBeNull();
    expect(claudeModel(null)).toBeNull();
  });
});

describe('a model the table does not list', () => {
  it("takes the window of its family's newest listed model", () => {
    expect(['claude-opus-5-6', 'claude-sonnet-6', 'claude-haiku-7-1-20270301', 'us.anthropic.claude-opus-6-v1:0', 'claude-opus-6[1m]'].map((id) => claudeWindow(id))).toEqual(Array(5).fill(1_000_000));
  });

  it('leaves a listed older model its own window', () => {
    expect(['claude-opus-4-5', 'claude-haiku-4-5'].map((id) => claudeWindow(id))).toEqual([200_000, 200_000]);
  });
});

describe('claudeWindow', () => {
  it("takes a model's window from the table, and an alias's from its family's newest model", () => {
    expect(claudeWindow('claude-sonnet-4-5')).toBe(200_000);
    expect(claudeWindow('claude-sonnet-4-5[1m]')).toBe(1_000_000);
    expect(claudeWindow('claude-opus-5-5')).toBe(1_000_000);
    // The table's newest Opus, Sonnet and Haiku all take 1,000,000.
    expect(['opus', 'sonnet', 'haiku', 'opus[1m]'].map(claudeWindow)).toEqual([1_000_000, 1_000_000, 1_000_000, 1_000_000]);
  });

  it('knows no window of a family the table does not list', () => {
    expect([claudeWindow('claude-unknown-9'), claudeWindow('gpt-6-luna'), claudeWindow('opus-max'), claudeWindow('claude-opus-next')]).toEqual([null, null, null, null]);
  });
});
