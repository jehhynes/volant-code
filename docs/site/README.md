# Website home page

The text of the website's home page ([home.md](home.md)). The website publishes it at each release, with the user docs in [docs/guide](../guide/README.md). Keep it true to the product, as the [README](../../README.md) is.

- A `##` heading starts a section. Reword a heading freely.
- A `<!-- section: name -->` line before a heading gives that section its designed layout on the website. Keep the line with its section. `problem` directly followed by `work-items` makes the page's opening scene, in which loose work falls into a Volant Code window: `problem` is its first caption and `work-items` its last, each a heading and one short paragraph. When both headings start with the same words, those words stand crooked and level out as the work lands, and only the ending changes. A section without a line gets a plain layout: its text, then its picture.
- The `<!-- title: text -->` line is the page's title in search results and browser tabs. Keep it under about 65 characters, and name the agents in it.
- A bullet that opens with a bold name and a colon, `- **Every session:** the plan…`, is a named point, which a layout may set apart.
- Link guide pages and pictures by relative path, as home.md does. Pictures are in [docs/images](../images); `review-short-dark.png` is `review-dark.png` drawn as a window 410 px shorter.

The names the website knows: `hero`, `problem`, `work-items`, `decide`, `devices`, `extend`, `yours`, `get-started`.

The page is short and visual on purpose: six sections after the hero, each built around a picture. Put detail in the [guide](../guide/README.md).

The window in the scene and the one that shows themes are drawn by the website, with invented work items, from the app's own colors and icons. When the app's list, tabs or session menu change visibly, say so in the change's evidence, so the website is updated with it.
