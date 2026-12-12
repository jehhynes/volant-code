import { absentOr, arrayOf, booleanSchema, isObject, nullOr, numberSchema, objectOf, stringSchema } from '@volant/shared/routes/schema';
import type { PolledTicket, PollResult, TicketLookup } from '@volant/domain/contract/source';
import type { TicketBlocker } from '@volant/domain/model';
import type { Schema } from '@volant/shared/routes/schema';

const ticket = objectOf<PolledTicket>({
  sourceKey: stringSchema,
  ref: stringSchema,
  number: absentOr(stringSchema),
  repo: stringSchema,
  sourceId: nullOr(stringSchema),
  title: stringSchema,
  url: stringSchema,
  assigned: booleanSchema,
  pool: booleanSchema,
  sortAt: nullOr(numberSchema),
  enteredAt: nullOr(numberSchema),
  blockers: absentOr(arrayOf(objectOf<TicketBlocker>({ url: stringSchema, ref: stringSchema, title: stringSchema }))),
  keyed: absentOr(booleanSchema),
});

/** A plugin's whole poll is checked before any ticket reaches the flow. */
export const pollResult: Schema<PollResult> = {
  parse(value) {
    if (isObject(value) && 'error' in value) return objectOf<{ error: string }>({ error: stringSchema }).parse(value);
    const parsed = objectOf<{ tickets: PolledTicket[] }>({ tickets: arrayOf(ticket) }).parse(value);
    if ('error' in parsed) return parsed;
    const conflict = parsed.value.tickets.findIndex((entry) => entry.assigned && entry.pool);
    return conflict === -1 ? parsed : { error: `tickets[${conflict}]: a ticket cannot be assigned and in the pool.` };
  },
};

/** A plugin's ticket lookup is checked as its poll is. */
export const lookupResult: Schema<TicketLookup> = {
  parse(value) {
    if (isObject(value) && 'error' in value) return objectOf<{ error: string }>({ error: stringSchema }).parse(value);
    if (isObject(value) && 'missing' in value) return value['missing'] === true ? { value: { missing: true } } : { error: 'missing: expected true.' };
    const parsed = objectOf<{ ticket: PolledTicket; assignmentKey: string | null }>({ ticket, assignmentKey: nullOr(stringSchema) }).parse(value);
    if ('error' in parsed) return parsed;
    return parsed.value.ticket.pool ? { error: 'ticket: a looked-up ticket is never in the pool.' } : parsed;
  },
};
