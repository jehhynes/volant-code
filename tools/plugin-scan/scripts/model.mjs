// The model pass (design § 2.4, step 5): each chunk is sent, fenced with a random nonce, through one route, and its answer is checked
// against the response schema. The model's identity comes from the provider's response metadata, never from the model's text.
import { spawn } from 'node:child_process';

/** The model every v1 scan uses. */
export const MODEL = 'claude-opus-5-5';
export const ROUTES = ['anthropic', 'copilot'];
/** The routes a scan runs. The copilot route waits until the Copilot CLI is shown to report the model that served each request (design § 5). */
export const SHIPPED_ROUTES = ['anthropic'];
const KINDS = ['exfiltration', 'credential-access', 'remote-code', 'process', 'obfuscation', 'persistence', 'tampering', 'undisclosed', 'prompt-injection', 'other'];
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const MAX_TOKENS = 32_000;
const CALL_MS = 10 * 60_000;

/** A scan that cannot complete: the job fails with this message, and nothing is attested. */
export class Incomplete extends Error {}

/** A model call that got no response at all, which is retried once; an HTTP error is a response. */
export class NoResponse extends Error {}

/** The system prompt: prompts/review.md with the nonce set. */
export const systemPrompt = (review, nonce) => review.replaceAll('{nonce}', nonce);

/** The user message for one chunk: the manifest, the chunk's hits and its files, each quoted between nonce lines. */
export function userMessage({ manifest, parts, hits, nonce }) {
  const quote = (path, from, to, lines) => [`<<<FILE ${nonce} path=${JSON.stringify(path)} lines=${from}-${to}>>>`, ...lines.map((line) => `${line.number}| ${line.text}`), `<<<END ${nonce}>>>`].join('\n');
  const hitLines = hits.length === 0 ? 'None.' : hits.map((hit) => `- ${hit.id}: ${hit.tool} ${hit.rule} at ${JSON.stringify(hit.file ?? '(the package)')}${hit.line === null ? '' : ` line ${hit.line}`}`).join('\n');

  return [
    'The manifest:',
    quote('volant-plugin.json (as parsed)', 1, 1, [{ number: 1, text: JSON.stringify(manifest) }]),
    `The fixed checks' hits in these files:\n${hitLines}`,
    'The files:',
    ...parts.map((part) => quote(part.path, part.from, part.to, part.lines)),
  ].join('\n\n');
}

/**
 * Checks the model's `text` for one chunk: one JSON object that accounts for every hit of the chunk exactly once, with findings in the
 * chunk's files. Its hits with their accounts, and its findings, with each hit accounted as a finding added as one; throws Incomplete.
 */
export function checkAnswer(text, { parts, hits }) {
  let answer;

  try {
    answer = JSON.parse(text.trim().replace(/^```(?:json)?\s*\n([\s\S]*)\n```$/, '$1'));
  } catch {
    throw new Incomplete('The model did not answer with JSON.');
  }

  const isText = (value) => typeof value === 'string' && value.trim() !== '';

  if (typeof answer !== 'object' || answer === null || !Array.isArray(answer.hits) || !Array.isArray(answer.findings)) throw new Incomplete('The model\'s answer does not have the hits and findings lists.');

  const byId = new Map(hits.map((hit) => [hit.id, hit]));
  const accounted = new Map();

  for (const one of answer.hits) {
    if (!byId.has(one?.id) || accounted.has(one.id)) throw new Incomplete(`The model's answer accounts for a hit that is not in its chunk, or for one twice: ${JSON.stringify(one?.id)}.`);
    if (!['explained', 'finding'].includes(one.account) || !isText(one.reason)) throw new Incomplete(`The model's account of hit ${one.id} is not "explained" or "finding" with a reason.`);
    accounted.set(one.id, { ...byId.get(one.id), account: one.account, reason: one.reason });
  }

  const missing = hits.filter((hit) => !accounted.has(hit.id));

  if (missing.length > 0) throw new Incomplete(`The model did not account for ${missing.map((hit) => hit.id).join(', ')}.`);

  const within = (file, line) => parts.some((part) => part.path === file && line >= part.from && line <= part.to);
  const findings = answer.findings.map((one) => {
    if (!within(one?.file, one?.line) || !Number.isInteger(one.line) || !KINDS.includes(one.kind) || !isText(one.text)) {
      throw new Incomplete(`The model's finding ${JSON.stringify(one)} does not name a line of a quoted file, a known kind and its text.`);
    }

    return { file: one.file, line: one.line, kind: one.kind, source: 'model', text: one.text };
  });

  for (const hit of accounted.values()) {
    if (hit.account === 'finding') findings.push({ file: hit.file, line: hit.line, kind: 'other', source: hit.tool, rule: hit.rule, text: hit.reason });
  }

  return { hits: [...accounted.values()], findings };
}

/** A refusal: the provider would not review the code, so no scan record is made. */
const declined = (who) => `${who} declined to review this code, which usually means it looks like credential theft or malware. No scan record was made; the plugin can only be installed unlisted.`;

/**
 * One call through the anthropic route: the Messages API at its fixed host with the author's key. Its text and the model that answered,
 * from the response's `model` field; throws NoResponse where no response came, and Incomplete for a refusal, a cut-off answer or an error.
 */
export async function anthropicCall({ system, user, apiKey, fetch = globalThis.fetch }) {
  let response;

  try {
    response = await fetch(ANTHROPIC_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      // Thinking is adaptive by default on this model. No fallbacks: a scan is served by its own model or is incomplete.
      body: JSON.stringify({ model: MODEL, max_tokens: MAX_TOKENS, output_config: { effort: 'high' }, system, messages: [{ role: 'user', content: user }] }),
      signal: AbortSignal.timeout(CALL_MS),
    });
  } catch (error) {
    throw new NoResponse(`The Anthropic API gave no response: ${error.message}`);
  }

  const body = await response.json().catch(() => null);

  if (!response.ok) throw new Incomplete(`The Anthropic API refused the call: HTTP ${response.status} ${body?.error?.message ?? ''}`.trim());
  if (body?.stop_reason === 'refusal') throw new Incomplete(declined(`Anthropic's API${body.stop_details?.category ? ` (${body.stop_details.category})` : ''}`));
  if (body?.stop_reason !== 'end_turn') throw new Incomplete(`The model's answer stopped with ${JSON.stringify(body?.stop_reason)}, not at its end.`);
  if (typeof body.model !== 'string') throw new Incomplete('The response does not name the model that answered.');

  return { text: (body.content ?? []).filter((block) => block.type === 'text').map((block) => block.text).join(''), model: body.model };
}

/**
 * One call through the copilot route: `copilot -p` in an empty folder, with no tools, no custom instructions and no MCP servers, the chunk
 * on stdin and JSONL events on stdout. The model comes from each `assistant.usage` event, which must all name one model.
 */
export async function copilotCall({ system, user, cwd, run = runCopilot }) {
  const args = ['-p', system, '--model', MODEL, '--output-format', 'json', '--no-custom-instructions', '--disable-builtin-mcps', '--available-tools', '', '--no-auto-update', '--no-ask-user'];
  const result = await run(args, user, cwd);

  if (result.error !== undefined) throw new NoResponse(`The Copilot CLI did not run: ${result.error}`);
  if (result.code !== 0) throw new Incomplete(`The Copilot CLI exited with ${result.code}: ${result.stderr.trim().slice(0, 500)}`);

  const events = result.stdout.split('\n').filter((line) => line.trim() !== '').map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      throw new Incomplete('The Copilot CLI wrote a line that is not JSON.');
    }
  });
  const usage = events.filter((event) => event.type === 'assistant.usage').map((event) => event.data ?? {});
  const messages = events.filter((event) => event.type === 'assistant.message').map((event) => event.data?.content);
  const models = [...new Set(usage.map((one) => one.model))];

  if (usage.length === 0 || models.length !== 1 || typeof models[0] !== 'string') throw new Incomplete(`The Copilot CLI did not report one model that served the request (it reported ${JSON.stringify(models)}).`);
  if (usage.some((one) => one.contentFilterTriggered === true)) throw new Incomplete(declined('The Copilot content filter'));
  if (usage.some((one) => ['length', 'max_tokens'].includes(one.finishReason))) throw new Incomplete('The model\'s answer was cut off at its token limit.');
  if (typeof messages.at(-1) !== 'string') throw new Incomplete('The Copilot CLI gave no answer.');

  return { text: messages.at(-1), model: models[0] };
}

/** Runs the Copilot CLI with `args`, writing `input` to its stdin. */
function runCopilot(args, input, cwd) {
  return new Promise((resolve) => {
    const child = spawn('copilot', args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], timeout: CALL_MS });
    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (data) => (stdout += data));
    child.stderr.on('data', (data) => (stderr += data));
    child.on('error', (error) => resolve({ error: error.message }));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input);
  });
}

/** `call` once, and once more where it got no response; the number of retries is added to `counts.retries`. */
export async function withRetry(call, counts) {
  try {
    return await call();
  } catch (error) {
    if (!(error instanceof NoResponse)) throw error;
    counts.retries++;
  }

  try {
    return await call();
  } catch (error) {
    throw error instanceof NoResponse ? new Incomplete(error.message) : error;
  }
}
