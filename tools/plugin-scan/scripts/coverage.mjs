// Coverage by content (design § 2.4, steps 2 and 3): every file that is UTF-8 text is read by the model whatever its extension; an image
// or font whose bytes match its extension is listed as not read; anything else makes the scan incomplete. Then the budget, and the chunks.

/** v1's model-input budget: text tokens estimated as bytes ÷ 3, in chunks of about 80K tokens, at Claude Opus 5.5's $4 per million input tokens. */
export const BUDGET = Object.freeze({ tokens: 400_000, chunkTokens: 80_000, bytesPerToken: 3, usdPerMillion: 4 });

const RIFF_WEBP = (data) => data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP';
const starts = (...bytes) => (data) => bytes.every((byte, at) => data[at] === byte);
/** The image and font types a scan need not read, by extension, each with the check of its magic bytes. */
const EXEMPT = {
  png: starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
  jpg: starts(0xff, 0xd8, 0xff),
  jpeg: starts(0xff, 0xd8, 0xff),
  gif: (data) => ['GIF87a', 'GIF89a'].includes(data.subarray(0, 6).toString('latin1')),
  webp: RIFF_WEBP,
  ico: starts(0x00, 0x00, 0x01, 0x00),
  woff: starts(0x77, 0x4f, 0x46, 0x46),
  woff2: starts(0x77, 0x4f, 0x46, 0x32),
};

const utf8 = new TextDecoder('utf-8', { fatal: true });

/** The text of `data`, or null where it is not UTF-8 or holds a NUL byte. */
function textOf(data) {
  if (data.includes(0)) return null;

  try {
    return utf8.decode(data);
  } catch {
    return null;
  }
}

/**
 * Sorts an archive's files (`readArchive`'s entries) into those the model reads, those exempt from reading, and those no scan can cover,
 * each of these with why.
 */
export function classify(entries) {
  const text = [];
  const notRead = [];
  const unreadable = [];

  for (const { path, dir, data } of entries) {
    if (dir) continue;

    const content = textOf(data);
    const type = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase();
    const exempt = type !== undefined && Object.hasOwn(EXEMPT, type);

    if (content !== null) text.push({ path, text: content, bytes: data.length });
    else if (exempt && EXEMPT[type](data)) notRead.push({ path, type: type === 'jpeg' ? 'jpg' : type });
    else unreadable.push({ path, reason: exempt ? `is not a ${type.toUpperCase()} file, as its extension says` : 'is binary content that a scan cannot read' });
  }

  return { text, notRead, unreadable };
}

/** The estimate of `text` files' tokens, chunks and input cost; `over` holds the refusal where they exceed the budget. */
export function estimate(text, budget = BUDGET) {
  const bytes = text.reduce((sum, file) => sum + file.bytes, 0);
  const estTokens = Math.ceil(bytes / budget.bytesPerToken);
  const usd = (estTokens * budget.usdPerMillion) / 1_000_000;
  const thousands = (tokens) => `${Math.round(tokens / 1000)}K`;
  const over = estTokens > budget.tokens ? `Too much text to scan (est. ${thousands(estTokens)} tokens; limit ${thousands(budget.tokens)}). Leave source maps and unused files out of the zip.` : null;

  return { bytes, estTokens, usd, over };
}

/**
 * Packs `text` files into chunks of at most `budget.chunkTokens` estimated tokens, splitting a larger file between lines, and a line longer
 * than a chunk, as minified code has, into pieces that keep its number. Each chunk holds its parts as `{ path, from, to, lines }`: `lines`
 * the `{ number, text }` it quotes, `from` and `to` the first and last line numbers.
 */
export function chunk(text, budget = BUDGET) {
  const limit = budget.chunkTokens * budget.bytesPerToken;
  // UTF-8 takes at most 3 bytes per UTF-16 code unit, so a piece of this many units fits in a chunk.
  const piece = Math.floor(limit / 3) - 1;
  const chunks = [];
  let parts = [];
  let bytes = 0;

  for (const file of [...text].sort((a, b) => (a.path < b.path ? -1 : 1))) {
    let part = null;

    file.text.split(/\r?\n/).forEach((line, at) => {
      for (let start = 0; start === 0 || start < line.length; start += piece) {
        const quoted = { number: at + 1, text: line.slice(start, start + piece) };
        const size = Buffer.byteLength(quoted.text) + 1;

        if (bytes + size > limit && parts.length > 0) {
          chunks.push(parts);
          parts = [];
          bytes = 0;
          part = null;
        }
        if (part === null) parts.push((part = { path: file.path, from: quoted.number, to: quoted.number, lines: [] }));
        part.lines.push(quoted);
        part.to = quoted.number;
        bytes += size;
      }
    });
  }

  if (parts.length > 0) chunks.push(parts);
  return chunks;
}
