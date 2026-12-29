// A work item being opened: its own head and a placeholder at once, then its conversation, or
// why it could not be opened in its place. The work item shown before never shows under another one's title.
import type { VNode } from 'preact';
import { t } from '../language/pageTexts.js';
import { ConnectionDot } from '../connection/connectionView.js';
import type { DotView } from '../connection/connectionView.js';
import { HeaderActionsContext } from '../conversation/header.js';
import { inTabWindow } from './tabWindow.js';

/** The work item being opened, and why it could not be, or null while it opens. */
export interface Opening {
  workItemId: number;
  title: string;
  error: string | null;
}

export function renderOpeningHead(opening: Opening, dot: DotView | null | undefined): VNode {
  return <OpeningHead opening={opening} dot={dot} />;
}

function OpeningHead({ opening, dot }: { opening: Opening; dot: DotView | null | undefined }) {
  const actions = HeaderActionsContext.use();

  return (
    <header class="header opening-head">
      <button type="button" class="icon back-toggle" data-action="back" onClick={actions.back} data-tip={t('app.opening.back.label')} aria-label={t('app.opening.back.label')}>
        <span class="codicon codicon-arrow-left" aria-hidden="true"></span>
      </button>
      {/* Drawn as the picker the work item's own head has, so the head keeps its height. */}
      <button type="button" class="picker opening-title" data-tip={opening.title} tabindex={-1} disabled>
        <span class="title">{opening.title}</span>
      </button>
      <ConnectionDot dot={dot} />
    </header>
  );
}

/** What a failed open offers: to try again, or to go back to the list. */
export interface OpeningActions {
  retry(): void;
  back(): void;
}

export function renderOpening(opening: Opening, actions: OpeningActions): VNode {
  if (opening.error !== null) {
    // A work item of a project the page does not show opens on no retry, so Back to work items is its one action.
    const retries = opening.error !== t('access.otherProject.error');

    return (
      <div class="opening-failed" role="alert">
        <h3>{t('app.opening.failed.label')}</h3>
        <p class="opening-why">{opening.error}</p>
        <div class="opening-actions">
          {retries ? (
            <button type="button" class="conn-primary" data-action="open-retry" onClick={actions.retry}>
              <span class="codicon codicon-refresh" aria-hidden="true"></span>
              {t('common.tryAgain.label')}
            </button>
          ) : null}
          {/* A tab window has no list to go back to. */}
          {inTabWindow() ? null : (
            <button type="button" class={retries ? 'opening-back' : 'conn-primary'} data-action="open-back" onClick={actions.back}>
              {t('app.opening.back.label')}
            </button>
          )}
        </div>
      </div>
    );
  }

  // The placeholder is drawn as the conversation is: the timeline's rows, replies as lines of text across the column and messages as bubbles.
  return (
    <div class="opening" role="status" aria-busy="true">
      <ul class="timeline">
        <li class="opening-note">
          <span class="codicon codicon-loading codicon-modifier-spin" aria-hidden="true"></span>
          <span>{t('app.opening.opening.status')}</span>
        </li>
        {PLACEHOLDER.map((row) =>
          typeof row === 'string' ? (
            <li class="message" aria-hidden="true">
              <div class="bubble">
                <div class="box opening-box" style={{ width: row }}></div>
              </div>
            </li>
          ) : (
            <li class="reply" aria-hidden="true">
              <div class="body">
                {row.map((paragraph) => (
                  <p class="opening-lines">
                    {paragraph.map((width) => (
                      <span class="opening-line" style={{ width: `${width}%` }}></span>
                    ))}
                  </p>
                ))}
              </div>
              <div class="meta"></div>
            </li>
          ),
        )}
      </ul>
    </div>
  );
}

/** The placeholder's rows: a message as its bubble's width, a reply as its paragraphs' line widths in percent of the column, the last line shorter. */
const PLACEHOLDER: (string | number[][])[] = ['9em', [[100, 96, 98, 62]], '15em', [[97, 100, 88], [94, 45]], '6em', [[99, 70]]];

/**
 * The tab strip in the place of the work item's own while it opens: Agent where the tabs hold it, then Changes and Console, dimmed and
 * inert, so the strip keeps its height and the work item's own replaces it in place. `column` for the strip atop the column right of the conversation.
 */
export function renderOpeningTabs(column: boolean): VNode {
  const labels = [...(column ? [] : [t('common.tab.agent.label')]), t('common.tab.changes.label'), t('common.tab.console.label')];

  return (
    <nav class={`tabs opening-tabs${column ? ' side-switch' : ''}`} aria-hidden="true">
      {labels.map((label, index) => (
        <button type="button" class={`tab${index === 0 ? ' selected' : ''}`} tabindex={-1} disabled>
          {label}
        </button>
      ))}
    </nav>
  );
}

/** The column right of the conversation while the work item opens: a loading note, or nothing once the open failed, whose reason the conversation's place shows. */
export function renderOpeningSide(opening: Opening): VNode | null {
  if (opening.error !== null) {
    return null;
  }

  return (
    <div class="opening opening-side" aria-busy="true">
      <p class="opening-note">
        <span class="codicon codicon-loading codicon-modifier-spin" aria-hidden="true"></span> {t('common.loading.status')}
      </p>
      <div class="opening-skeleton"></div>
      <div class="opening-skeleton short"></div>
    </div>
  );
}
