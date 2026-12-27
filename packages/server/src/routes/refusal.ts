import { english } from '@volant/shared/language/texts';
import type { Message, MessageKey, ValuesOf } from '@volant/shared/language/texts';

/** A refusal's body for the page to show in its own language: the message, and its English text for a page whose build does not have the key. */
export function refusal<K extends MessageKey>(key: K, ...values: ValuesOf<K>): { error: string; message: Message } {
  const given: Message['values'] | undefined = values[0] ?? undefined;

  return { error: english.t(key, ...values), message: { key, ...(given === undefined ? {} : { values: given }) } };
}
