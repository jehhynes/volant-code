/** A text whose `<code>…</code>` parts, such as a file name or a key, are drawn as code, and whose `<a>…</a>` part links to `href` in a new tab. */
export function RichText({ text, href }: { text: string; href?: string }) {
  return (
    <>
      {text.split(/(<(?:code|a)>.*?<\/(?:code|a)>)/).map((part, at) => {
        const found = /^<(code|a)>(.*)<\/\1>$/.exec(part);

        if (found === null) return part;
        return found[1] === 'code' ? <code key={at}>{found[2]}</code> : <a key={at} {...(href === undefined ? {} : { href })} target="_blank" rel="noopener noreferrer">{found[2]}</a>;
      })}
    </>
  );
}
