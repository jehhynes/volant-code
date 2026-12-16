// A stylesheet imported as its text, for `host.style` (tools/plugin-page.mjs loads .css as text).
declare module '*.css' {
  const text: string;
  export default text;
}
