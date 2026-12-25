// Markup the page does not build itself: Markdown from markdown-it, with raw HTML off. It becomes Preact nodes, so it is patched with the rest of the page.
import { h } from 'preact';
import type { ComponentChild } from 'preact';
import { Markup } from './markdown.js';

/** Attributes whose presence alone sets them, given to Preact as true so it sets the property. */
const BOOLEANS = new Set(['disabled', 'checked', 'selected', 'open', 'hidden', 'multiple', 'required', 'autofocus', 'reversed']);
/** The controls a skipped body keeps out of the Tab order, with anything else that has a tab stop, as a reply's thumbnail. */
const CONTROLS = new Set(['a', 'button', 'summary', 'input', 'select', 'textarea']);

function node(from: Node, skipped: boolean): ComponentChild {
  if (from.nodeType === 3) {
    return from.nodeValue;
  }

  if (from.nodeType !== 1) {
    return null;
  }

  const element = from as Element;
  const props: Record<string, unknown> = {};

  for (const { name, value } of element.attributes) {
    // No renderer draws an event handler; one is never carried over.
    if (!/^on/i.test(name)) {
      props[name] = BOOLEANS.has(name) ? true : value;
    }
  }

  if (skipped && (CONTROLS.has(element.localName) || element.hasAttribute('tabindex'))) {
    props['tabindex'] = '-1';
  }

  // Keyed by `data-key`, `data-id` or `id`, so two controls keyed apart are never one turned into the other.
  const key = element.getAttribute('data-key') ?? element.getAttribute('data-id') ?? (element.id === '' ? null : element.id);

  if (key !== null) {
    props['key'] = key;
  }

  return h(element.localName, props, ...[...element.childNodes].map((child) => node(child, skipped)));
}

/**
 * Nodes for markup the Markdown renderer made. With `skipped`, its links and controls stay out of the Tab order, as in a folded reply's fade,
 * which a click still reaches but the keyboard skips. The parsed HTML is not kept: each partial text of a reply being written is another, and
 * their nodes slowed the whole page, while an unchanged reply is not drawn again (`kept`).
 */
export function trusted(markup: Markup, skipped = false): ComponentChild {
  const html = Markup.html(markup);

  if (html === '') {
    return null;
  }

  const template = document.createElement('template');

  template.innerHTML = html;

  const nodes = [...template.content.childNodes].map((one) => node(one, skipped));

  return nodes.length === 1 ? nodes[0] : nodes;
}
