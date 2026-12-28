/** A text whose `<code>…</code>` parts, such as a file name or a key, are drawn as code. */
export function WithCode({ text }: { text: string }) {
  return <>{text.split(/<code>(.*?)<\/code>/).map((part, at) => (at % 2 === 0 ? part : <code key={at}>{part}</code>))}</>;
}
