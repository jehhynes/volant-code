import { clone, type Field as Declared, type Json, type JsonObject } from '@volant/shared/routes/settingsRoutes';
import type { OwnField } from '@volant/shared/settings/field';
import { t } from '../language/pageTexts.js';
import type { EditorState } from './settingsModel.js';

/** `color` is a tile color's swatches, its placeholder the color that applies while unset; `letter` a tile's one or two characters. */
type FieldKind = 'text' | 'integer' | 'boolean' | 'select' | 'list' | 'prompt' | 'key' | 'model' | 'color' | 'letter' | 'secret';

export interface FieldOption {
  value: string;
  label: string;
  /** A tooltip. */
  title?: string;
}

/**
 * A setting or playbook field: `path` is a dotted path from the settings root, or a playbook field name; `help` explains
 * it, empty for none; `placeholder` is the value that applies when it is empty; `fallback` a checkbox's value when the key is absent;
 * `listDefault` a list whose default is not empty, so an absent key shows the default and an emptied list is saved as `[]`. An empty text or
 * number field shows `hint`, else "Default: <placeholder>"; `unit` follows a number field, and `required` marks a field the server needs.
 */
export interface Field {
  path: string;
  label: string;
  kind: FieldKind;
  help: string;
  placeholder?: string;
  hint?: string;
  unit?: string;
  required?: boolean;
  options?: readonly FieldOption[];
  fallback?: boolean;
  listDefault?: readonly string[];
  /** Whether a `secret` field holds a value, which the page never reads. */
  isSet?: boolean;
  /** Drawn off and not changeable, its stored value kept, as a playbook's Auto-start while `sessions.autoStart` is off. */
  disabled?: boolean;
  /** A `model` field's companions, the paths of the harness, effort and speed it edits with it as one Model and harness selector. */
  companions?: { readonly harness?: string; readonly effort?: string; readonly speed?: string };
}

/**
 * A page section; an `advanced` one starts collapsed, showing its fields' labels beside its heading. A `block` section
 * holds what Settings draws besides fields: the paired devices, or where settings.json and the config folder are; a `themes` block draws the
 * color scheme and each scheme's theme, a `background` block each scheme's image. `errorPaths` are settings a block shows the errors of, such as a project's `managedBy`.
 */
export interface Section {
  heading: string;
  fields: readonly Field[];
  advanced?: boolean;
  block?: 'devices' | 'links' | 'project-identity' | 'project-auto-start' | 'join' | 'environment' | 'connect-process' | 'updates' | 'file' | 'browser' | 'repos' | 'themes' | 'background' | 'harness' | 'harness-head' | 'plugins' | 'plugin-listing';
  /** A `harness` block's harness. */
  harness?: string;
  /** A `project-identity` or `project-auto-start` block's project. */
  project?: string;
  errorPaths?: readonly string[];
}

export const isObject = (value: unknown): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A value's JSON text, `undefined` for an absent one, to compare two values. */
export const json = (value: Json | undefined): string => (value === undefined ? 'undefined' : JSON.stringify(value));

export const SEGMENT = /^[a-z0-9][a-z0-9-]*$/;

/** The value at a dotted path; undefined when any part is missing. */
export function getAt(root: Json | undefined, path: string): Json | undefined {
  let node: Json | undefined = root;

  for (const key of path.split('.')) {
    node = isObject(node) && Object.hasOwn(node, key) ? node[key] : undefined;
  }

  return node;
}

/** A copy of `root` with `path` set, or removed when `value` is undefined; intermediate objects are created. */
export function setAt(root: JsonObject, path: string, value: Json | undefined): JsonObject {
  const copy = clone(root);
  const keys = path.split('.');
  let parent: JsonObject = copy;

  for (const key of keys.slice(0, -1)) {
    const child = parent[key];

    if (isObject(child)) {
      parent = child;
    } else {
      const created: JsonObject = {};

      parent[key] = created;
      parent = created;
    }
  }

  const last = keys[keys.length - 1]!;

  if (value === undefined) {
    delete parent[last];
  } else {
    parent[last] = clone(value);
  }

  return copy;
}

/**
 * `value` without a harness's object, `harnesses` or `models.default` that a cleared field left empty: each holds only declared fields, so an
 * empty one reads as absent. Other empty objects, such as a source of its kind's defaults (`sources.board: {}`), mean something and stay.
 */
export function withoutEmptyHarnesses(value: JsonObject): JsonObject {
  const empty = (entry: Json | undefined): boolean => isObject(entry) && Object.keys(entry).length === 0;
  const next: JsonObject = { ...value };
  const harnesses = next['harnesses'];

  if (isObject(harnesses)) {
    const kept = Object.fromEntries(Object.entries(harnesses).filter(([, entry]) => !empty(entry)));

    if (Object.keys(kept).length === 0) delete next['harnesses'];
    else next['harnesses'] = kept;
  }

  const models = next['models'];

  if (isObject(models) && empty(models['default'])) {
    const { default: _empty, ...rest } = models;

    if (Object.keys(rest).length === 0) delete next['models'];
    else next['models'] = rest;
  }

  return next;
}

/** Reads a settings field's input; undefined removes the key, so the default applies. Text that is not a number is kept, so the check names the field. */
export function readField(kind: FieldKind, input: string, checked = false, keepEmpty = false): Json | undefined {
  const trimmed = input.trim();

  switch (kind) {
    case 'boolean':
      return checked;
    case 'integer':
      return trimmed === '' ? undefined : /^-?\d+$/.test(trimmed) && Number.isSafeInteger(Number(trimmed)) ? Number(trimmed) : input;
    case 'list': {
      const lines = input.split('\n').map((line) => line.trim()).filter((line) => line !== '');

      return lines.length === 0 && !keepEmpty ? undefined : lines;
    }
    default:
      return input === '' ? undefined : input;
  }
}

/** The choices for a select, keeping a configured value that is not among them. */
export function withCurrent(options: readonly FieldOption[], current: Json | undefined): FieldOption[] {
  return typeof current === 'string' && current !== '' && !options.some((option) => option.value === current) ? [...options, { value: current, label: t('settings.missingChoice.label', { value: current }) }] : [...options];
}

/** A harness's name as the server gives it, else its ID. */
export const harnessName = (state: EditorState, harness: string): string => state.config.harnessLabels[harness] || harness;

/** The harness sessions run in when `models.default.harness` is unset: the server's first harness. */
export const defaultHarness = (state: EditorState): string | undefined => state.config.harnesses[0];

/** A field Volant Code declares, with its texts in the page's language. */
export const inWords = (entry: OwnField): Declared => ({
  ...entry,
  label: t(entry.label),
  ...(entry.help === undefined ? {} : { help: t(entry.help) }),
  ...(entry.hint === undefined ? {} : { hint: t(entry.hint) }),
  ...(entry.optionLabels === undefined ? {} : { optionLabels: Object.fromEntries(Object.entries(entry.optionLabels).map(([option, label]) => [option, t(label)])) }),
});

/** A section's declared field at `key` as the editor draws it at `prefix.key`; a schedule's `day` is found by its `type` too. */
export const declaredAt = (fields: readonly OwnField[], prefix: string, key: string, type?: Declared['type']): Field =>
  declaredField(inWords(fields.find((entry) => entry.key === key && (type === undefined || entry.type === type))!), `${prefix}.${key}`);

/**
 * A declared setting as the editor's field: a default shows in an empty field, or is a checkbox's state or a list's lines. A select's choices
 * take their declared labels, with the one that leaves the key unset first.
 */
export function declaredField(entry: Declared, path: string): Field {
  // parseConfig leaves out a map, which the editor does not draw.
  const kind = entry.type === 'path' ? 'text' : (entry.type as FieldKind);
  const field: Field = { path, label: entry.label, kind, help: typeof entry.help === 'string' ? entry.help : '' };
  const given = entry.default;

  if (entry.type === 'boolean') {
    return { ...field, fallback: given === true };
  }

  if (entry.type === 'model') {
    const prefix = path.slice(0, path.lastIndexOf('.') + 1);
    const companions = Object.fromEntries(Object.entries(entry.companions ?? {}).map(([part, key]) => [part, `${prefix}${key}`]));

    return { ...field, companions };
  }

  const shown = (typeof given === 'string' && given !== '') || typeof given === 'number' ? String(given) : undefined;
  const hint = entry.hint;
  const labels: Record<string, unknown> = isObject(entry.optionLabels) ? entry.optionLabels : {};
  const labelOf = (option: string): string => (typeof labels[option] === 'string' ? labels[option] : option);
  const unset = typeof labels[''] === 'string' ? [{ value: '', label: labels[''] }] : [];

  return {
    ...field,
    ...(Array.isArray(given) ? { listDefault: given.filter((line): line is string => typeof line === 'string') } : {}),
    ...(typeof shown === 'string' ? { placeholder: shown } : {}),
    ...(typeof hint === 'string' ? { hint } : {}),
    ...(typeof entry.unit === 'string' ? { unit: entry.unit } : {}),
    ...(entry.type === 'select' && Array.isArray(entry.options) ? { options: [...unset, ...entry.options.map((option) => ({ value: option, label: labelOf(option) }))] } : {}),
  };
}

/** A field with what it shows: its text or checked state, the option chosen, and the errors that name it. */
export interface FieldView {
  field: Field;
  text: string;
  checked: boolean;
  selected: string;
  errors: string[];
}

export interface SectionView {
  heading: string;
  advanced: boolean;
  block?: Section['block'];
  project?: string;
  harness?: string;
  /** What a collapsed Advanced section holds, beside its heading. */
  summary: string;
  fields: FieldView[];
}

/** What a field shows for its value: an absent list with a default shows the default; a checkbox without a value shows its fallback. */
export function fieldView(field: Field, value: Json | undefined, errors: string[]): FieldView {
  const shown =
    value === undefined && field.listDefault !== undefined
      ? field.listDefault.join('\n')
      : value === undefined || value === null
        ? ''
        : Array.isArray(value)
          ? value.map((entry) => (typeof entry === 'string' ? entry : JSON.stringify(entry))).join('\n')
          : typeof value === 'string'
            ? value
            : JSON.stringify(value);
  const checked = field.disabled !== true && (typeof value === 'boolean' ? value : field.fallback === true);
  const selected = typeof value === 'string' ? value : (field.placeholder ?? '');

  return { field, text: shown, checked, selected, errors };
}
