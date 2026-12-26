import { randomUUID } from 'node:crypto';
import type { HolderAccess, PipeTail } from '@volant/holder';
import type { PermissionRequest } from '@volant/domain/contract/permission';
import type { NativeRequest } from '@volant/shared/routes/sessionRoutes';
import type { MarkerReading } from '@volant/domain/contract/harness';
import { splitVariant } from '../models.js';
import { callLabel, countsAsCall } from '../transcript/steps.js';
import { WAITS } from '../view.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (typeof v === 'object' && v !== null ? (v as Json) : {});
const items = (v: unknown): Json[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const current = (options: unknown, key: string) => str(items(options).find((one) => one['id'] === key)?.['currentValue']);

/** `agy` 1.6.1 listed no `auto` on Linux where AppArmor blocks its terminal sandbox; it names the sandbox, admin controls or rollout as the cause (AG36). */
export const NO_AUTO =
  "Antigravity does not offer Auto on this computer: Auto needs Antigravity's terminal sandbox, and Google may not have enabled it for this account. Choose Accept edits or Bypass permissions.";

type Pending = { id: string | number; call: string; seq: number; card?: PermissionRequest; question?: NativeRequest; properties: Json; busy: boolean };

/** One ACP process per launch. The holder retains unanswered requests across server restarts. */
export class AgyAcp {
  #tail: PipeTail | undefined;
  #calls = new Map<string, { resolve: (value: Json) => void; reject: (error: Error) => void }>();
  #open = new Map<string, Pending>();
  #turns = new Set<string>();
  /** The tool calls running now, by `toolCallId`, oldest first, with their labels; emptied when the turn ends. */
  #running = new Map<string, string>();
  #seq = 0;
  #error: string | null = null;
  #ended: number | null = null;
  #modelUpdate: ((options: unknown) => void) | undefined;
  modes: string[] | null = null;
  permissionMode: string | null = null;
  variant: string | null = null;
  conversation: string;
  closed = false;

  constructor(
    private holder: HolderAccess,
    readonly session: string,
    readonly launch: string,
    conversation: string,
    private now: () => number,
    /** Hears each request the agent adds or withdraws, which may leave the session's state as it was. */
    private requestsChanged: () => void = () => {},
  ) {
    this.conversation = conversation;
  }

  async follow(): Promise<void> {
    const replay = deferred<void>();
    const timer = setTimeout(() => replay.reject(new Error('The terminal host did not replay Antigravity.')), 10000);
    try {
      this.#tail = await this.holder.tail({
        session: this.session,
        launch: this.launch,
        after: null,
        onLine: (seq, line) => this.#line(seq, line),
        onGap: () => {
          this.#error = 'Antigravity output was lost. Stop and resume the session.';
        },
        onReplayed: () => replay.resolve(),
        onExit: (_code, stderr) => this.close(stderr || 'Antigravity exited.'),
        onClose: (err) => {
          this.close(err?.message);
          replay.reject(new Error('The Antigravity connection closed.'));
        },
      });
      await replay.promise;
    } finally {
      clearTimeout(timer);
    }
  }

  close(reason = 'Antigravity disconnected.') {
    this.closed = true;
    this.#running.clear();
    this.#tail?.close();
    for (const call of this.#calls.values()) call.reject(new Error(reason));
    this.#calls.clear();
  }

  #write(message: Json) {
    if (this.closed) return Promise.reject(new Error('Antigravity disconnected.'));
    return this.holder.writePipe(this.session, this.launch, JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  }

  async #call(method: string, params: Json): Promise<Json> {
    const id = randomUUID();
    const call = deferred<Json>();
    this.#calls.set(id, call);
    const timer = setTimeout(() => call.reject(new Error('Antigravity did not confirm ' + method + '.')), 15000);
    try {
      void this.#write({ id, method, params }).catch(call.reject);
      return await call.promise;
    } finally {
      clearTimeout(timer);
      this.#calls.delete(id);
    }
  }

  async start(cwd: string, mode: string, variant: string) {
    await this.#call('initialize', { protocolVersion: 1, clientCapabilities: { elicitation: { form: {} } } });
    const opened = await this.#call(this.conversation ? 'session/resume' : 'session/new', { cwd, mcpServers: [], ...(this.conversation ? { sessionId: this.conversation } : {}) });
    const id = str(opened['sessionId']) || this.conversation;
    if (!id || (this.conversation && this.conversation !== id)) throw new Error('Antigravity did not open the requested conversation.');
    this.conversation = id;
    const modes = obj(opened['modes']);
    this.modes = items(modes['availableModes']).map((one) => str(one['id'])).filter(Boolean);
    this.permissionMode = current(opened['configOptions'], 'mode') || null;
    await this.setPermissionMode(mode);
    this.variant = str(obj(opened['models'])['currentModelId']) || null;
    await this.model(variant);
  }

  async setPermissionMode(mode: string) {
    if (this.cards().length) throw new Error('Answer the permission prompt first.');
    if (this.modes !== null && !this.modes.includes(mode)) throw new Error(mode === 'auto' ? NO_AUTO : `Antigravity does not offer permission mode ${mode} here.`);
    if (this.permissionMode === mode) return;
    const result = await this.#call('session/set_config_option', { sessionId: this.conversation, configId: 'mode', value: mode });
    const confirmed = current(result['configOptions'], 'mode');
    if (confirmed !== mode) throw new Error(`Antigravity did not confirm permission mode ${mode}.`);
    this.permissionMode = confirmed;
  }

  /** set_model changes the model and effort together. Its empty reply precedes the confirming config update. */
  async model(variant: string) {
    if (this.variant === variant) return;
    const { model, effort } = splitVariant(variant);
    const update = deferred<void>();
    this.#modelUpdate = (options) => {
      if (current(options, 'model') === model && (effort === null || current(options, 'thought_level') === effort)) update.resolve();
    };
    const timer = setTimeout(() => update.reject(new Error('Antigravity did not confirm ' + variant + '. Check the session before continuing.')), 15000);
    try {
      await Promise.all([this.#call('session/set_model', { sessionId: this.conversation, modelId: variant }), update.promise]);
      this.variant = variant;
    } finally {
      clearTimeout(timer);
      this.#modelUpdate = undefined;
    }
  }

  async prompt(text: string) {
    const id = 'turn-' + randomUUID();
    this.#turns.add(id);
    this.#ended = null;
    this.#error = null;
    try {
      await this.#write({ id, method: 'session/prompt', params: { sessionId: this.conversation, prompt: [{ type: 'text', text }] } });
    } catch (error) {
      this.#turns.delete(id);
      throw error;
    }
  }

  cancel() {
    return this.#write({ method: 'session/cancel', params: { sessionId: this.conversation } });
  }

  marker(): MarkerReading | null {
    const at = this.#ended ?? this.now();
    if (this.#open.size) return { at, observed: { state: 'waiting', detail: this.cards().length ? WAITS.permission : WAITS.question } };
    if (this.#error) return { at, observed: { state: 'failed', detail: this.#error } };
    if (this.#turns.size) return { at, observed: { state: 'running', detail: null } };
    return this.#ended === null ? null : { at, observed: { state: 'idle', detail: null } };
  }

  /** The labels of the tool calls running now, oldest first. */
  running(): string[] {
    return [...this.#running.values()];
  }

  cards() {
    return [...this.#open.values()].flatMap((one) => (one.card ? [one.card] : []));
  }
  questions() {
    return [...this.#open.values()].flatMap((one) => (one.question ? [one.question] : []));
  }

  async answer(key: string, value: unknown) {
    const pending = this.#open.get(key);
    if (!pending || pending.busy) throw new Error('This request has changed. Check the conversation.');
    let result: Json;
    if (pending.card) {
      if (!pending.card.decisions.some((one) => one.id === value)) throw new Error('Choose an offered answer.');
      result = { outcome: { outcome: 'selected', optionId: value } };
    } else {
      const content: Json = {};
      for (const q of pending.question!.questions) {
        const given = str(obj(value)[q.id]);
        if (!given) throw new Error('Answer ' + q.question + ' first.');
        const choices = items(obj(pending.properties[q.id])['oneOf']);
        const selected = choices.find((one) => one['title'] === given);
        if (selected) content[q.id] = selected['const'];
        else if (pending.properties[q.id + '_other']) content[q.id + '_other'] = given;
        else if (!choices.length) content[q.id] = given;
        else throw new Error('Choose an offered answer.');
      }
      result = { action: 'accept', content };
    }
    pending.busy = true;
    try {
      await this.#write({ id: pending.id, result });
      this.#open.delete(key);
      this.#ack();
    } finally {
      pending.busy = false;
    }
  }

  #ack() {
    const floor = Math.min(this.#seq, ...[...this.#open.values()].map((one) => one.seq - 1));
    if (floor > 0) void this.holder.ack(this.session, this.launch, floor).catch(() => {});
  }

  /**
   * A `tool_call` or `tool_call_update` (agy 1.6.1: `toolCallId`, `name`, `rawInput`, `status` `in_progress`, `pending` while it asks permission,
   * then `completed` or `failed`): a pending or running call is running, an ended one not. A loaded conversation's history replays its calls
   * completed, so it adds nothing.
   */
  #tool(update: Json) {
    const kind = update['sessionUpdate'];
    const id = str(update['toolCallId']);
    const status = str(update['status']);
    if ((kind !== 'tool_call' && kind !== 'tool_call_update') || !id) return;
    if (status === 'completed' || status === 'failed') this.#running.delete(id);
    else if ((status === 'pending' || status === 'in_progress') && str(update['name']) && !this.#running.has(id)) {
      const args = update['rawInput'] ?? update['args'];
      if (countsAsCall(args)) this.#running.set(id, callLabel(str(update['name']), args));
    }
  }

  #line(seq: number, line: string) {
    this.#seq = seq;
    let message: Json;
    try {
      message = obj(JSON.parse(line));
    } catch {
      return;
    }
    const id = message['id'];
    const params = obj(message['params']);
    const method = message['method'];
    if (method === undefined && typeof id === 'string') {
      const error = str(obj(message['error'])['message']);
      const call = this.#calls.get(id);
      if (call) {
        if (message['error']) call.reject(new Error(error || 'Antigravity refused the request.'));
        else call.resolve(obj(message['result']));
      } else if (id.startsWith('turn-')) {
        this.#turns.delete(id);
        if (!this.#turns.size) {
          this.#ended = this.now();
          this.#error = error || null;
          this.#open.clear();
          this.#running.clear();
          this.#ack();
          this.requestsChanged();
        }
      }
      return;
    }
    if (this.conversation && params['sessionId'] && params['sessionId'] !== this.conversation) {
      if (typeof id === 'string' || typeof id === 'number') void this.#write({ id, error: { code: -32602, message: 'Unexpected conversation.' } }).catch(() => {});
      return;
    }
    if (method === 'session/update') {
      const update = obj(params['update']);
      if (update['sessionUpdate'] === 'config_option_update') {
        const options = update['configOptions'];
        this.permissionMode = current(options, 'mode') || this.permissionMode;
        this.#modelUpdate?.(options);
      }
      this.#tool(update);
      if (update['sessionUpdate'] === 'tool_call_update' && ['completed', 'failed'].includes(str(update['status']))) {
        for (const [key, one] of this.#open) {
          if (one.call && one.call === update['toolCallId']) {
            this.#open.delete(key);
            this.#ack();
            this.requestsChanged();
          }
        }
      }
      return;
    }
    if (typeof id !== 'string' && typeof id !== 'number') return;
    const key = this.launch + ':' + seq;
    const tool = obj(params['toolCall']);
    const properties = obj(obj(params['requestedSchema'])['properties']);
    const pending: Pending = { id, seq, properties, call: str(tool['toolCallId'] ?? params['toolCallId']), busy: false };
    if (method === 'session/request_permission') {
      const raw = obj(tool['rawInput']);
      const command = str(raw['CommandLine']);
      const summary = command || str(tool['title']) || str(tool['name']);
      const decisions: PermissionRequest['decisions'] = [];
      for (const option of items(params['options'])) {
        const kind = option['kind'] === 'allow_once' ? 'allow-once' : option['kind'] === 'reject_once' ? 'deny' : option['kind'] === 'allow_always' ? 'allow-always' : null;
        if (kind && str(option['optionId'])) decisions.push({ kind, id: str(option['optionId']), label: kind === 'allow-once' ? 'Allow once' : str(option['name']) || kind });
      }
      pending.card = {
        id: key,
        tool: str(tool['name']) || 'Antigravity',
        summary: summary.split('\n')[0]!,
        detail: command ? (command.includes('\n') ? command : null) : JSON.stringify(raw, null, 2),
        asker: { kind: 'main' },
        why: null,
        since: this.now(),
        expires: null,
        decisions,
        more: false,
        notNow: decisions.length ? null : 'Unknown permission choices. Stop the turn to withdraw this request.',
      };
    } else if (method === 'elicitation/create' && params['mode'] === 'form' && Object.keys(properties).length && Object.values(properties).every((field) => obj(field)['type'] === 'string')) {
      const questions = Object.entries(properties)
        .filter(([name]) => !name.endsWith('_other'))
        .map(([name, field]) => ({ id: name, question: str(obj(field)['title']) || name, options: items(obj(field)['oneOf']).map((one) => str(one['title'])) }));
      pending.question = { shape: 'request', id: key, title: str(params['message']) || 'Antigravity asks you', kind: 'question', questions, decisions: [] };
    } else {
      void this.#write({ id, error: { code: -32601, message: 'Volant Code does not support this request.' } }).catch(() => {});
      return;
    }
    this.#open.set(key, pending);
    this.requestsChanged();
  }
}
