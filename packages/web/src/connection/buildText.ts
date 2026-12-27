import { timeAt } from '@volant/shared/time';

/** An environment's build as its `hello` names it, with when it was packed or committed in this device's time zone, when the server knows. */
export function buildText(build: string, at: number | undefined, now = Date.now()): string {
  return at === undefined ? build : `${build} (${timeAt(at, now, 'dated')})`;
}
