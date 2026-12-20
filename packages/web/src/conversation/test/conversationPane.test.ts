import { describe, expect, it } from 'vitest';
import { foldClick } from '../conversationPane.js';

/** Whether a click on the element `selector` finds in `markup` opens or closes a fold; `cancel` cancels it first, as the sender's button does. */
function clicks(markup: string, selector: string, cancel = false): boolean {
  const host = document.createElement('div');
  let result = false;

  host.innerHTML = markup;
  document.body.append(host);
  host.addEventListener('click', (event) => void (result = foldClick(event)));
  host.querySelector(selector)!.addEventListener('click', (event) => cancel && event.preventDefault());
  host.querySelector<HTMLElement>(selector)!.click();
  host.remove();
  return result;
}

describe('a click that opens or closes a fold', () => {
  const line = '<details><summary><span class="who">From <button type="button" class="from-name">Claude s1</button></span><span class="delivery">Waits</span><button type="button" class="resend">Open console</button><time>9:05</time></summary><div class="body"><p>Text</p></div></details>';

  it('is one on a fold\'s summary or its text, and on a fold with no summary, whose summary the browser draws', () => {
    expect(clicks(line, 'summary')).toBe(true);
    expect(clicks(line, 'time')).toBe(true);
    expect(clicks(line, '.who')).toBe(true);
    expect(clicks('<details><p>Text</p></details>', 'details')).toBe(true);
  });

  it('is none on a control in the summary, a canceled click, the fold\'s opened text, or a nested summary-less fold\'s text', () => {
    expect(clicks(line, '.resend')).toBe(false);
    expect(clicks(line, '.from-name', true)).toBe(false);
    expect(clicks(line, 'summary', true)).toBe(false);
    expect(clicks(line, '.body p')).toBe(false);
    expect(clicks('<details><summary>A</summary><summary class="second">B</summary></details>', '.second')).toBe(false);
    expect(clicks('<details><p>Text</p></details>', 'p')).toBe(false);
  });
});
