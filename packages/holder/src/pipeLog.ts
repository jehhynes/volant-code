/** A pipe program's output line, or `lost`: a line longer than the cap, which keeps its seq but not its text. */
export type PipeLine = { seq: number; data: string } | { seq: number; lost: true };

type Kept = PipeLine & { bytes: number };

/**
 * One launch's stdout as numbered lines, the line text opaque. It keeps the lines above the ack floor up to `cap` bytes, and the lines at or
 * below it only while all kept lines fit in `keep` bytes. A line counts its `\n`.
 */
export class PipeLog {
  /** Dropped lines are cleared at once, so their text is freed before the array is compacted. */
  readonly #lines: Array<Kept | null> = [];
  /** The index of the oldest kept line in `#lines`; the array is compacted once half of it is dropped. */
  #head = 0;
  #bytes = 0;
  /** The unfinished line; dropped once it passes the cap, which `#overflow` then marks until its `\n`. */
  #partial: Buffer[] = [];
  #partialBytes = 0;
  #overflow = false;
  #last = 0;
  #floor = 0;
  /** The newest seq dropped while above the floor, so a replay from before it reports a gap. */
  #lostThrough = 0;

  constructor(
    private readonly keep: number,
    private readonly cap: number,
  ) {}

  /** The seq of the newest line, 0 before any. */
  get last(): number {
    return this.#last;
  }

  get floor(): number {
    return this.#floor;
  }

  /** The bytes of the kept lines. */
  get bytes(): number {
    return this.#bytes;
  }

  /** Splits a chunk into lines at `\n`, which never occurs inside a UTF-8 sequence; returns the lines it numbered. */
  push(chunk: Buffer): PipeLine[] {
    const added: PipeLine[] = [];
    let start = 0;

    for (let index = chunk.indexOf(10); index !== -1; index = chunk.indexOf(10, start)) {
      this.#append(chunk.subarray(start, index));
      added.push(this.#add(1));
      start = index + 1;
    }

    if (start < chunk.length) {
      // A copy, so the stream's buffer is not kept alive by a slice of it.
      this.#append(Buffer.from(chunk.subarray(start)));
    }

    if (added.length > 0) {
      this.#trim();
    }

    return added;
  }

  /** Numbers the output after the last `\n`, once the stream has ended; null when there is none. */
  end(): PipeLine | null {
    if (this.#partialBytes === 0 && !this.#overflow) {
      return null;
    }

    const line = this.#add(0);

    this.#trim();

    return line;
  }

  /** Raises the floor to `seq`; a lower seq leaves it. Why not, or null. */
  ack(seq: number): string | null {
    if (seq > this.#last) {
      return `Line ${seq} has not been written; the last line is ${this.#last}.`;
    }

    if (seq > this.#floor) {
      this.#floor = seq;
      this.#trim();
    }

    return null;
  }

  /**
   * The kept lines after `after`, or after the floor for null, and `gap`: the first seq after the lines above both `after` and the floor that
   * the cap dropped from the start of the log, or null when none were. A lost line among them stands for its own gap.
   */
  replay(after: number | null): { gap: number | null; lines: PipeLine[] } {
    const from = after ?? this.#floor;
    const lines: PipeLine[] = [];

    for (let index = this.#head; index < this.#lines.length; index++) {
      const { bytes: _bytes, ...line } = this.#lines[index]!;

      // A lost line the floor has passed is no gap: the reader acked past it.
      if (line.seq > from && !('lost' in line && line.seq <= this.#floor)) {
        lines.push(line);
      }
    }

    const gap = this.#lostThrough > Math.max(from, this.#floor) ? (this.#lines[this.#head]?.seq ?? this.#last + 1) : null;

    return { gap, lines };
  }

  #append(part: Buffer): void {
    if (this.#overflow) {
      return;
    }

    this.#partial.push(part);
    this.#partialBytes += part.length;

    if (this.#partialBytes > this.cap) {
      this.#partial = [];
      this.#partialBytes = 0;
      this.#overflow = true;
    }
  }

  /** Numbers the unfinished line, `delimiter` the bytes of its `\n`. */
  #add(delimiter: number): PipeLine {
    const seq = ++this.#last;
    const kept: Kept = this.#overflow || this.#partialBytes + delimiter > this.cap ? { seq, lost: true, bytes: 0 } : { seq, data: Buffer.concat(this.#partial).toString('utf8'), bytes: this.#partialBytes + delimiter };

    this.#partial = [];
    this.#partialBytes = 0;
    this.#overflow = false;
    this.#lines.push(kept);
    this.#bytes += kept.bytes;

    const { bytes: _bytes, ...line } = kept;

    return line;
  }

  #trim(): void {
    while (this.#head < this.#lines.length) {
      const oldest = this.#lines[this.#head]!;

      if (this.#bytes > this.cap) {
        if (oldest.seq > this.#floor) {
          this.#lostThrough = oldest.seq;
        }
      } else if (this.#bytes <= this.keep || oldest.seq > this.#floor) {
        break;
      }

      this.#bytes -= oldest.bytes;
      this.#lines[this.#head] = null;
      this.#head++;
    }

    if (this.#head > 0 && this.#head * 2 >= this.#lines.length) {
      this.#lines.splice(0, this.#head);
      this.#head = 0;
    }
  }
}
