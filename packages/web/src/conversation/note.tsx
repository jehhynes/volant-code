// A note above the composer (composer.css's `.session-note`): an icon in its tone, its text, then the buttons that act on it.
import type { ComponentChildren } from 'preact';

export function Note({ icon, spin = false, tone = 'muted', class: own, title, text, children }: { icon: string; spin?: boolean; tone?: string; class?: string; title?: string | undefined; text: ComponentChildren; children?: ComponentChildren }) {
  return (
    <div class={`session-note${own === undefined ? '' : ` ${own}`}`} role="status">
      <span class={`codicon codicon-${icon}${spin ? ' codicon-modifier-spin' : ''} state-icon tone-${tone}`} aria-hidden="true"></span>
      <span class="session-note-text" data-tip={title}>
        {text}
      </span>
      {children}
    </div>
  );
}
