// Which reading says how much of the machine's RAM is free to use, per OS (docs/product.md § Load meter).
import { freemem } from 'node:os';

/**
 * Reads the bytes of RAM free to use. On macOS `os.freemem()` leaves out memory it can reclaim, such as file cache, so a healthy Mac would read as
 * nearly full; `process.availableMemory()` counts it.
 */
export function memoryReader(platform: NodeJS.Platform = process.platform, reads = { freemem, availableMemory: () => process.availableMemory() }): () => number {
  return platform === 'darwin' ? reads.availableMemory : reads.freemem;
}
