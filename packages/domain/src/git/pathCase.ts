/**
 * Whether paths on the platform name one file whatever their case: Windows, and macOS, whose volumes are case-insensitive unless formatted
 * otherwise. Linux names differ by case. Only Windows also takes a backslash as a separator; elsewhere it is a file name character.
 */
export function foldsPathCase(platform: string | undefined): boolean {
  return platform === 'win32' || platform === 'darwin';
}

/** A path in the form the platform compares: lower case where `foldsPathCase`, as given elsewhere. */
export function caseKey(path: string, platform: string | undefined): string {
  return foldsPathCase(platform) ? path.toLowerCase() : path;
}

/** The platform the code runs on: Node's, or none in a browser, where paths are compared as given. */
export function hostPlatform(): string | undefined {
  return (globalThis as { process?: { platform?: string } }).process?.platform;
}
