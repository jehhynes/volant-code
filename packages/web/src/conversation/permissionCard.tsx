/**
 * A permission card (design §4.4): a tool call the session's agent waits on the operator to allow, with who asks, what it runs, the harness's
 * answers, a Deny's reason, the agent's own deadline, and the Console for what the card leaves out. Allow always saves a rule for later prompts,
 * so it takes two presses: the first arms it, the second sends it; any change of the card, or a press elsewhere, disarms it.
 */
import type { VNode } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { PermissionCard, PermissionDecision } from '@volant/shared/conversation/permission';
import type { ServerRequest } from '@volant/shared/routes/sessionRoutes';
import { DelayedRead } from '../shell/readDelay.js';

/** What a permission card does: answer it, keep its reason as typed, and open the Console. */
export interface PermissionCardActions {
  /** Sends the decision, with the card's reason when it takes one; resolves with why the server refused it, or null once it answered. */
  answerPermission(requestId: string, decision: string): Promise<string | null>;
  requestValue(field: string, value: string, draw: boolean): void;
  /** Opens the session's Console tab, or null when the session has none. */
  openConsole: (() => void) | null;
}

/** Text with `code` spans, as a harness's labels and summaries write commands and rules. */
export function codeSpans(text: string): (string | VNode)[] {
  return text.split('`').map((part, index) => (index % 2 === 1 ? <code key={index}>{part}</code> : part));
}

/** A pressed button's mark while its answer is on its way. */
export function Going(): VNode {
  return (
    <>
      <span class="codicon codicon-loading codicon-modifier-spin" aria-hidden="true"></span>
      <span class="qc-sr">Sending… </span>
    </>
  );
}

/** Who asks, as the card's title says it: the session's agent by its harness's name, or one of its agents. */
export function askerText(card: Pick<PermissionCard, 'asker' | 'tool'>, who: string): string {
  return card.asker.kind === 'main' ? `${who} asks to use ${card.tool}` : `${who}'s ${card.asker.label} asks to use ${card.tool}`;
}

/** The time left before the agent decides itself, as m:ss, and none once it passed. */
export function timeLeft(expires: number, now: number): string | null {
  const seconds = Math.ceil((expires - now) / 1000);

  return seconds <= 0 ? null : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** The agent's own deadline, counting down each second. */
function Countdown({ expires, now }: { expires: number; now: () => number }): VNode | null {
  const [, tick] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => tick((count) => count + 1), 1000);

    return () => clearInterval(timer);
  }, [expires]);

  const left = timeLeft(expires, now());

  return left === null ? null : (
    <span class="permission-countdown" data-tip="The agent decides by itself when this runs out.">
      Ends in {left}
    </span>
  );
}

const ORDER: Record<PermissionDecision['kind'], number> = { 'allow-once': 0, 'allow-always': 1, deny: 2 };

/**
 * `title` replaces the line naming who asks, for a card Volant Code itself asks.
 */
export function PermissionCardView({ card, who, values, actions, now, title }: { card: PermissionCard; who: string; values: ReadonlyMap<string, string>; actions: PermissionCardActions; now: () => number; title?: string }): VNode {
  const shape = JSON.stringify(card);
  // The decision armed, with the card as it was then, so a card that changed since never takes the second press as a confirmation.
  const [armedAt, setArmed] = useState<{ id: string; shape: string } | null>(null);
  const armed = armedAt !== null && armedAt.shape === shape ? armedAt.id : null;
  // The decision pressed, from the press until the server answers: the card takes no other press meanwhile.
  const [pressed, setPressed] = useState<string | null>(null);
  const sending = pressed !== null;
  // Why the server refused this card's last answer, shown in the card while it shows the same request.
  const [refused, setRefused] = useState<{ why: string; shape: string } | null>(null);
  const armedButton = useRef<HTMLButtonElement | null>(null);

  // Any change of the card ends the arming for good, so a card that changes back is never armed again.
  useEffect(() => setArmed(null), [shape]);
  const field = `${card.id}:reason`;
  const reasoned = card.decisions.find((decision) => decision.reason !== undefined);

  // A press, or a focus moved by the keyboard, anywhere but the armed button disarms it.
  useEffect(() => {
    if (armed === null) return undefined;

    const away = (event: Event): void => {
      if (!(event.target instanceof Node) || armedButton.current?.contains(event.target) !== true) setArmed(null);
    };

    document.addEventListener('pointerdown', away, true);
    document.addEventListener('focusin', away, true);
    return () => {
      document.removeEventListener('pointerdown', away, true);
      document.removeEventListener('focusin', away, true);
    };
  }, [armed]);

  const press = (decision: PermissionDecision): void => {
    if (sending) return;

    if (decision.kind === 'allow-always' && armed !== decision.id) {
      setArmed({ id: decision.id, shape });
      return;
    }

    setArmed(null);
    setRefused(null);
    setPressed(decision.id);
    void actions.answerPermission(card.id, decision.id).then(
      (why) => {
        setPressed(null);
        if (why !== null) setRefused({ why, shape });
      },
      () => setPressed(null),
    );
  };
  const more = card.more && card.notNow === null;
  const links = [
    actions.openConsole === null ? null : (
      <button type="button" class="link" data-action="open-console" onClick={actions.openConsole}>
        {more ? 'More choices…' : 'Open console'}
      </button>
    ),
  ].filter((one) => one !== null);
  const key = `permission-${card.id}`;

  return (
    <div class={`request permission${card.notNow === null ? '' : ' not-now'}`} data-key={key} key={key} aria-busy={sending}>
      <div class="request-title">
        <span class="codicon codicon-shield" aria-hidden="true"></span>
        <span class="permission-asker">{title ?? askerText(card, who)}</span>
        {card.expires === null || card.notNow !== null ? null : <Countdown expires={card.expires} now={now} />}
      </div>
      {card.notNow === null ? (
        <>
          <code class="permission-summary">{card.summary}</code>
          {card.why === null ? null : <p class="permission-why">{card.why}</p>}
          {card.detail === null ? null : (
            <details class="permission-detail">
              <summary>Details</summary>
              <pre>{card.detail}</pre>
            </details>
          )}
          <div class="request-actions">
            {card.decisions
              .filter((decision) => decision.reason === undefined)
              .sort((a, b) => ORDER[a.kind] - ORDER[b.kind])
              .map((decision) => {
                const isArmed = armed === decision.id;
                const going = pressed === decision.id;

                return (
                  <button
                    type="button"
                    class={`request-button${decision.kind === 'allow-once' ? ' primary' : decision.kind === 'allow-always' ? ' emphasis' : ''}${isArmed ? ' armed' : ''}${going ? ' going' : ''}`}
                    data-decision={decision.id}
                    disabled={sending}
                    {...(isArmed ? { ref: armedButton } : {})}
                    onClick={() => press(decision)}
                  >
                    {going ? <Going /> : null}
                    {isArmed ? <>Press again: {codeSpans(decision.label)}</> : codeSpans(decision.label)}
                  </button>
                );
              })}
          </div>
          {armed === null ? null : <p class="permission-armed">It applies to later prompts too.</p>}
          {reasoned === undefined ? null : (
            <div class="permission-deny">
              <input
                class="question-other request-field request-reason"
                type="text"
                data-field={field}
                placeholder={reasoned.reason!.placeholder}
                defaultValue={values.get(field) ?? ''}
                maxLength={2000}
                onInput={(event) => actions.requestValue(field, event.currentTarget.value, false)}
              />
              <button type="button" class={`request-button${pressed === reasoned.id ? ' going' : ''}`} data-decision={reasoned.id} disabled={sending} onClick={() => press(reasoned)}>
                {pressed === reasoned.id ? <Going /> : null}
                {codeSpans(reasoned.label)}
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          {card.notNow.startsWith('Reading ') ? <DelayedRead class="permission-not-now">{card.notNow}</DelayedRead> : <p class="permission-not-now">{card.notNow}</p>}
          {card.detail === null ? <code class="permission-summary">{card.summary}</code> : <pre class="permission-summary permission-screen">{card.detail}</pre>}
        </>
      )}
      {refused === null || refused.shape !== shape ? null : (
        <p class="permission-refused" role="alert">
          {refused.why}
        </p>
      )}
      {links.length > 0 ? <p class="permission-more">{links}</p> : null}
    </div>
  );
}

/**
 * A request Volant Code holds for the operator's Allow, as the permission card draws it: the session a message goes to, or where and how a new
 * work item runs, the message's first line and the whole message, Allow for this work item as a lasting grant, and Deny. The grant takes one
 * press, unlike a tool's lasting rule (operator decision 2026-12-20).
 */
export function serverRequestCard(request: ServerRequest): PermissionCard {
  return {
    id: `${request.kind}:${request.id}`,
    tool: request.kind === 'message-approval' ? 'a message' : 'a new work item',
    summary: request.summary,
    detail: request.detail,
    asker: { kind: 'main' },
    why: request.kind === 'message-approval' ? `To ${request.machine}:${request.target}` : `On ${request.machine}: ${request.options}`,
    since: request.since,
    expires: null,
    decisions: [
      { id: 'allow', kind: 'allow-once', label: 'Allow for this work item' },
      { id: 'deny', kind: 'deny', label: 'Deny' },
    ],
    more: false,
    notNow: null,
  };
}

/** The held request's card, answered through `answer`; it has no reason field and no Console. */
export function ServerRequestView({ request, values, answer, requestValue, now }: { request: ServerRequest; values: ReadonlyMap<string, string>; answer: (requestId: number, decision: 'allow' | 'deny') => Promise<string | null>; requestValue: PermissionCardActions['requestValue']; now: () => number }): VNode {
  const actions: PermissionCardActions = { answerPermission: (_id, decision) => answer(request.id, decision === 'allow' ? 'allow' : 'deny'), requestValue, openConsole: null };

  return <PermissionCardView card={serverRequestCard(request)} who="Volant Code" values={values} actions={actions} now={now} title={request.kind === 'message-approval' ? `Let this work item message sessions on ${request.machine}?` : `Let this work item start work items on ${request.machine}?`} />;
}
