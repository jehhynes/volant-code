/**
 * Whether `name` is a branch name a view or Settings may give as a base, such as `origin/develop`: a short ref name as git spells one, never
 * read as an option or as revision syntax (`..`, `^`, `~`, `:`, `@{`).
 */
export function validBaseName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    name.length <= 200 &&
    !name.startsWith('-') &&
    !name.startsWith('/') &&
    !/[\s~^:?*[\\\0-\x1f\x7f]/.test(name) &&
    !name.includes('..') &&
    !name.includes('@{') &&
    !name.includes('//') &&
    name !== '@' &&
    !/(\/|\.)$/.test(name) &&
    !name.split('/').some((part) => part.startsWith('.') || part.endsWith('.lock'))
  );
}
