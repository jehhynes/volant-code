import { t } from '../../language/pageTexts.js';
import { describe, expect, it } from 'vitest';
import { renderOpening } from '../opening.js';
import { html } from '../../test/html.js';

const actions = { retry: () => {}, back: () => {} };
const failed = (error: string): string => html(renderOpening({ workItemId: 4, title: 'Fix the cart badge', error }, actions));

describe('a failed open', () => {
  it('offers Try again and Back to work items', () => {
    const markup = failed('That work item is gone.');

    expect(markup).toContain('data-action="open-retry"');
    expect(markup).toContain('class="opening-back" data-action="open-back"');
  });

  it("offers only Back to work items, as its one action, for a work item of a project the page has not selected", () => {
    const markup = failed(t('access.otherProject.error'));

    expect(markup).toContain(t('access.otherProject.error'));
    expect(markup).not.toContain('open-retry');
    expect(markup).toContain('class="conn-primary" data-action="open-back"');
  });
});
