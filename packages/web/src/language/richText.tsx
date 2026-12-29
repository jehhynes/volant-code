import { Fragment } from 'preact';
import type { ComponentChild } from 'preact';

/**
 * A text whose `<code>…</code>` parts, such as a file name or a key, are drawn as code, whose `<a>…</a>` part links to `href` in a new tab, and
 * whose `<b>…</b>` parts are bold, or as `bold` draws them.
 */
export function RichText({ text, href, bold = (part) => <b>{part}</b> }: { text: string; href?: string; bold?: (part: string) => ComponentChild }) {
  return (
    <>
      {text.split(/(<(?:code|a|b)>.*?<\/(?:code|a|b)>)/).map((part, at) => {
        const found = /^<(code|a|b)>(.*)<\/\1>$/.exec(part);

        if (found === null) return part;
        if (found[1] === 'b') return <Fragment key={at}>{bold(found[2]!)}</Fragment>;
        return found[1] === 'code' ? <code key={at}>{found[2]}</code> : <a key={at} {...(href === undefined ? {} : { href })} target="_blank" rel="noopener noreferrer">{found[2]}</a>;
      })}
    </>
  );
}
