/** Brings a message a press showed into view within its scroll boxes, at once where the operator asks for reduced motion. */
export function showMessage(node: Element | null): void {
  node?.scrollIntoView?.({ block: 'nearest', behavior: globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true ? 'auto' : 'smooth' });
}
