// The columns that hold model choices as JSON: a model reference (`sessions.requested`, `workItems.model`) and a preference
// (`workItems.startChoice`), each checked by the wire's schema when read.
import { modelPreferenceSchema, modelRefSchema } from '@volant/shared/models';
import type { ModelPreference, ModelRef } from '@volant/shared/models';
import { json, optional } from './columns.js';

const isModelRef = (value: unknown): value is ModelRef => !('error' in modelRefSchema.parse(value));

const isModelPreference = (value: unknown): value is ModelPreference => {
  const parsed = modelPreferenceSchema.parse(value);

  // Only a preference written as read back: no field the schema leaves out, in any order.
  return !('error' in parsed) && typeof value === 'object' && value !== null && Object.keys(value).length === Object.keys(parsed.value).length;
};

export const optionalModelRef = optional(json(isModelRef, 'a JSON model reference'));
export const optionalModelPreference = optional(json(isModelPreference, 'a JSON model preference'));
