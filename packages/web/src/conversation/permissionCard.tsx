/**
 * A permission card (design §4.4): a tool call the session's agent waits on the operator to allow, with who asks, what it runs, the harness's
 * answers, a Deny's reason, the agent's own deadline, and the Console for what the card leaves out. Allow always saves a rule for later prompts,
 * so it takes two presses: the first arms it, the second sends it; any change of the card, or a press elsewhere, disarms it.
 */
import type { VNode } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';
import type { PermissionCard, PermissionDecision } from '@volant/shared/conversation/permission';

/** What a permission card does: answer it, keep its reason as typed, open the Console, and interrupt the turn. */
export interface PermissionCardActions {
  /** Sends the decision, with the card's reason when it takes one; resolves with why the server refused it, or null once it answered. */
  answerPermission(requestId: string, decision: string): Promise<string | null>;
  requestValue(field: string, value: string, draw: boolean): void;
  /** Opens the session's Console tab, or null when the session has none. */
  openConsole: (() => void) | null;
  interrupt(): void;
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
    <span class="permission-countdown" title="The agent decides by itself when this runs out.">
      Ends in {left}
    </span>
  );
}

const ORDER: Record<PermissionDecision['kind'], number> = { 'allow-once': 0, 'allow-always': 1, deny: 2 };

export function PermissionCardView({ card, session, who, values, actions, now }: { card: PermissionCard; session: SessionView | null; who: string; values: ReadonlyMap<string, string>; actions: PermissionCardActions; now: () => number }): VNode {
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
  const interrupt = session !== null && session.modes.active.includes('structured') && (session.state === 'running' || session.state === 'waiting');
  const links = [
    actions.openConsole === null ? null : (
      <button type="button" class="link" data-action="open-console" onClick={actions.openConsole}>
        Open console
      </button>
    ),
    interrupt ? (
      <button type="button" class="link" data-action="interrupt" title="End this turn; the session and any message you queued stay." onClick={() => actions.interrupt()}>
        Interrupt
      </button>
    ) : null,
  ].filter((one) => one !== null);
  const key = `permission-${card.id}`;
  const more = card.more && card.notNow === null;

  return (
    <div class={`request permission${card.notNow === null ? '' : ' not-now'}`} data-key={key} key={key} aria-busy={sending}>
      <div class="request-title">
        <span class="codicon codicon-shield" aria-hidden="true"></span>
        <span class="permission-asker">{askerText(card, who)}</span>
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
          <p class="permission-not-now">{card.notNow}</p>
          {card.detail === null ? <code class="permission-summary">{card.summary}</code> : <pre class="permission-summary permission-screen">{card.detail}</pre>}
        </>
      )}
      {refused === null || refused.shape !== shape ? null : (
        <p class="permission-refused" role="alert">
          {refused.why}
        </p>
      )}
      {more || links.length > 0 ? (
        <p class="permission-more">
          {more ? <span>More choices in the Console</span> : null}
          {links}
        </p>
      ) : null}
    </div>
  );
}
