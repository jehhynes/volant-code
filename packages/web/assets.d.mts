import type { PAGE_ASSETS } from '@volant/web';

/** The page's files, with each entry's script as `bundle` answers it, and `texts` in place of the English text, by key. */
export function pageAssets(bundle: (entry: string, define?: Record<string, string>) => Promise<string>, diffBuild: string, texts?: Readonly<Record<string, string>>): Promise<{ PAGE_ASSETS: typeof PAGE_ASSETS; PAGE_SCRIPT_HASHES: string[] }>;
