// The scan of one plugin release (design § 2.4): run by plugin-scan.yml at the release's tag, it downloads the zip once, checks it under the
// archive contract, covers it by content within the budget, runs the fixed checks and the model pass, and writes the predicate that the
// workflow attests with that same zip. A scan that cannot complete throws Incomplete, and the job fails with no attestation.
//
// Every input that the author controls (the tag, the release, the files, the model's answers) reaches this script as data: through the
// environment, files and `gh`'s answers, never through workflow expressions in shell source.
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ArchiveError, extractArchive, LIMITS, readArchive } from '../lib/archive.mjs';
import { guarddogHits, numbered, patternHits } from './checks.mjs';
import { chunk, classify, estimate } from './coverage.mjs';
import { anthropicCall, checkAnswer, copilotCall, Incomplete, MODEL, ROUTES, SHIPPED_ROUTES, systemPrompt, userMessage, withRetry } from './model.mjs';

/** This scanner's version, which scan-versions.json maps to the scanner's commit. */
export const SCAN_VERSION = '1.0.0';
export const PREDICATE_TYPE = 'https://github.com/jehhynes/volant-code/blob/main/tools/plugin-scan/predicate-v1.md';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Runs `command` with `args`: its exit code and output. */
export function run(command, args, { cwd } = {}) {
  return new Promise((resolve) => {
    execFile(command, args, { cwd, maxBuffer: 64 * 1024 * 1024, timeout: 10 * 60_000 }, (error, stdout, stderr) => {
      resolve({ code: error === null ? 0 : typeof error.code === 'number' ? error.code : 1, stdout, stderr: stderr || (error?.message ?? '') });
    });
  });
}

/** The release `env` names, checked: the route, the tag the job runs at, and the published release with its one plugin zip. */
async function release(env, exec) {
  if (!ROUTES.includes(env.ROUTE)) throw new Incomplete(`The route must be ${ROUTES.join(' or ')}; it is ${JSON.stringify(env.ROUTE ?? '')}.`);
  if (!SHIPPED_ROUTES.includes(env.ROUTE)) throw new Incomplete(`The ${env.ROUTE} route is not available yet; use ${SHIPPED_ROUTES.join(' or ')}.`);
  if (env.ROUTE === 'anthropic' && !env.ANTHROPIC_API_KEY) throw new Incomplete('The anthropic route needs the ANTHROPIC_API_KEY secret.');

  const version = /^refs\/tags\/v(\d+\.\d+\.\d+)$/.exec(env.GITHUB_REF ?? '')?.[1];

  if (version === undefined) throw new Incomplete('The scan runs only at a release tag v<x.y.z>: run it from the release job, or dispatch it with the tag as the ref.');
  if (!/^[0-9a-f]{40}$/.test(env.GITHUB_SHA ?? '')) throw new Incomplete('The job names no commit.');

  const tag = `v${version}`;
  const viewed = await exec('gh', ['release', 'view', tag, '--repo', env.GITHUB_REPOSITORY, '--json', 'tagName,isDraft,isPrerelease,assets']);

  if (viewed.code !== 0) throw new Incomplete(`No published release for ${tag}: ${viewed.stderr.trim()}`);

  const found = JSON.parse(viewed.stdout);
  const names = (found.assets ?? []).map((asset) => String(asset.name));
  const zips = names.filter((name) => new RegExp(`^[a-z0-9][a-z0-9-]*-${version.replaceAll('.', '\\.')}\\.zip$`).test(name));

  if (found.tagName !== tag || found.isDraft || found.isPrerelease) throw new Incomplete(`The release ${tag} is a draft or a prerelease.`);
  if (zips.length !== 1 || !names.includes('checksums.txt')) throw new Incomplete(`The release ${tag} needs one <plugin ID>-${version}.zip and a checksums.txt.`);

  return { tag, version, commit: env.GITHUB_SHA, zip: zips[0], id: zips[0].slice(0, -`-${version}.zip`.length) };
}

/** Downloads the release's zip and checksums once into `folder`, and checks the zip's SHA-256: its path, bytes and hash. */
async function download({ tag, zip }, env, exec, folder) {
  const got = await exec('gh', ['release', 'download', tag, '--repo', env.GITHUB_REPOSITORY, '--pattern', zip, '--pattern', 'checksums.txt', '--dir', folder]);

  if (got.code !== 0) throw new Incomplete(`The release's files were not downloaded: ${got.stderr.trim()}`);
  if (statSync(join(folder, zip)).size > LIMITS.zipBytes) throw new Incomplete(`${zip} is larger than ${LIMITS.zipBytes} bytes, the plugin archive limit.`);

  const bytes = readFileSync(join(folder, zip));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const listed = readFileSync(join(folder, 'checksums.txt'), 'utf8').split(/\r?\n/).map((line) => /^([0-9a-fA-F]{64}) [ *](.+)$/.exec(line)).find((line) => line?.[2] === zip)?.[1]?.toLowerCase();

  if (listed !== sha256) throw new Incomplete(listed === undefined ? `checksums.txt does not list ${zip}.` : `${zip}'s SHA-256 is ${sha256}, and checksums.txt says ${listed}.`);
  return { path: join(folder, zip), bytes, sha256 };
}

/**
 * Scans the release `env` names and writes `out/predicate.json` and `out/subject/<zip>`, the file to attest; `exec` runs `gh` and GuardDog,
 * `call` sends one chunk through the route and answers `{ text, model }`. Answers the predicate; throws Incomplete.
 */
export async function scan({ env, out, exec = run, call, log = () => {}, nonce = randomBytes(16).toString('hex') }) {
  const facts = await release(env, exec);

  mkdirSync(join(out, 'release'), { recursive: true });

  const zip = await download(facts, env, exec, join(out, 'release'));
  let archive;

  try {
    archive = readArchive(zip.bytes);
  } catch (error) {
    throw new Incomplete(error instanceof ArchiveError ? `${facts.zip} breaks the plugin archive rules: ${error.message}` : error.message);
  }

  if (archive.manifest.id !== facts.id) throw new Incomplete(`${facts.zip} holds the plugin ${JSON.stringify(archive.manifest.id)}; its file name says ${facts.id}.`);

  const { text, notRead, unreadable } = classify(archive.entries);

  if (unreadable.length > 0) throw new Incomplete(`The scan cannot cover ${unreadable.map((file) => `${file.path}, which ${file.reason}`).join('; ')}. Plugins with native, WebAssembly or other binary content are unlisted only.`);

  const estimated = estimate(text);
  const parts = chunk(text);

  log(`Text: ${estimated.bytes} bytes, est. ${estimated.estTokens} tokens in ${parts.length} chunks, about $${estimated.usd.toFixed(2)} of model input.`);
  if (estimated.over !== null) throw new Incomplete(estimated.over);
  if (parts.length === 0) throw new Incomplete('The zip holds no text for the model to read.');

  // GuardDog reads the files from a new folder of their own; nothing in them runs.
  const files = join(mkdtempSync(join(tmpdir(), 'plugin-')), 'files');

  extractArchive(zip.path, files);

  const guarddog = await exec('guarddog', ['npm', 'scan', files, '--output-format', 'json']);
  const version = await exec('guarddog', ['--version']);
  const guarddogVersion = version.code === 0 ? version.stdout.trim() : '';
  const patterns = JSON.parse(readFileSync(join(ROOT, 'patterns.json'), 'utf8'));
  let hits;

  try {
    if (guarddog.code !== 0) throw new Error(`GuardDog exited with ${guarddog.code}: ${guarddog.stderr.trim()}`);
    if (guarddogVersion === '') throw new Error('GuardDog did not give its version.');
    hits = numbered([...guarddogHits(JSON.parse(guarddog.stdout)), ...patternHits(text, patterns)]);
  } catch (error) {
    throw new Incomplete(`The fixed checks did not finish: ${error.message}`);
  }

  const system = systemPrompt(readFileSync(join(ROOT, 'prompts', 'review.md'), 'utf8'), nonce);
  const counts = { retries: 0 };
  const accounted = [];
  const findings = [];
  let model = null;

  // Each hit belongs to the first chunk that quotes its line; one with no line in any chunk, as a metadata rule's, to the first chunk.
  const home = (hit) => Math.max(0, parts.findIndex((chunkParts) => chunkParts.some((part) => part.path === hit.file && hit.line >= part.from && hit.line <= part.to)));

  for (const [at, chunkParts] of parts.entries()) {
    const chunkHits = hits.filter((hit) => home(hit) === at);
    const answer = await withRetry(() => call({ system, user: userMessage({ manifest: archive.manifest, parts: chunkParts, hits: chunkHits, nonce }) }), counts);

    if (answer.model !== MODEL) throw new Incomplete(`Chunk ${at + 1} was answered by ${JSON.stringify(answer.model)}, not ${MODEL}.`);
    model = answer.model;

    const checked = checkAnswer(answer.text, { parts: chunkParts, hits: chunkHits });

    accounted.push(...checked.hits);
    findings.push(...checked.findings);
    log(`Chunk ${at + 1} of ${parts.length}: ${checked.hits.length} hits accounted for, ${checked.findings.length} findings.`);
  }

  const predicate = {
    scanVersion: SCAN_VERSION,
    route: env.ROUTE,
    tag: facts.tag,
    commit: facts.commit,
    zipSha256: zip.sha256,
    tools: { model, modelSource: 'provider-response', guarddog: guarddogVersion, patterns: patterns.version, node: process.version },
    files: { read: text.length, notRead },
    estTokens: estimated.estTokens,
    chunks: parts.length,
    transportRetries: counts.retries,
    hits: accounted.sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1))).map(({ id, tool, rule, file, line, account, reason }) => ({ id, tool, rule, file, line, account, reason })),
    findings,
    runAttempt: Number(env.GITHUB_RUN_ATTEMPT ?? 1),
  };

  mkdirSync(join(out, 'subject'), { recursive: true });
  copyFileSync(zip.path, join(out, 'subject', facts.zip));
  writeFileSync(join(out, 'predicate.json'), `${JSON.stringify(predicate, null, 2)}\n`);
  log(`Scan complete: ${findings.length} findings, ${accounted.filter((hit) => hit.account === 'finding').length} of ${accounted.length} hits unexplained, ${notRead.length} files not read.`);
  return predicate;
}

/** `text` safe to print in an Actions log line: no line breaks that could start a workflow command. */
const logLine = (text) => text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const env = process.env;
  const out = process.argv[2] ?? join(env.RUNNER_TEMP ?? tmpdir(), 'scan');
  const log = (text) => {
    console.log(logLine(text));
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${text}\n\n`);
  };
  const empty = mkdtempSync(join(tmpdir(), 'model-'));
  const call = env.ROUTE === 'copilot' ? (prompt) => copilotCall({ ...prompt, cwd: empty }) : (prompt) => anthropicCall({ ...prompt, apiKey: env.ANTHROPIC_API_KEY ?? '' });

  scan({ env, out, call, log }).catch((error) => {
    console.log(`::error::${logLine(error instanceof Incomplete ? `Scan incomplete: ${error.message}` : `Scan failed: ${error.stack ?? error}`)}`);
    process.exitCode = 1;
  });
}
