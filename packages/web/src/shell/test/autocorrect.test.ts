import { describe, expect, it } from 'vitest';
import { promptAutocorrect } from '../autocorrect.js';

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';

describe('autocorrect in prompt boxes (autocorrect.ts)', () => {
  it('is off on a Mac and left to the keyboard on an iPhone and on an iPad, which says it is a Mac', () => {
    expect(promptAutocorrect({ userAgent: MAC, maxTouchPoints: 0 })).toBe('off');
    expect(promptAutocorrect({ userAgent: MAC, maxTouchPoints: 5 })).toBeUndefined();
    expect(promptAutocorrect({ userAgent: IPHONE, maxTouchPoints: 5 })).toBeUndefined();
  });
});
