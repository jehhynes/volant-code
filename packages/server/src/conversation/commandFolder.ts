import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SlashCommand } from '@volant/shared/routes/sessionRoutes';

/** A command's name. A file named otherwise, such as README.md, is no command. */
const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** What a prompt file says it is for: its front matter's `description`, else its first heading, else nothing. */
export function promptDescription(text: string): string {
  const front = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1];
  const given = front === undefined ? undefined : /^description:[ \t]*(.+)$/m.exec(front)?.[1]?.trim();

  return given?.replace(/^(["'])(.*)\1$/, '$2') ?? /^#[ \t]+(.+?)[ \t]*$/m.exec(text)?.[1] ?? '';
}

/** The prompt files of `folder` as slash commands, by name: `<name>/SKILL.md`, else `<name>.md`. Throws when the folder cannot be read. */
export async function folderCommands(folder: string): Promise<SlashCommand[]> {
  const names = [...new Set((await readdir(folder)).map((entry) => entry.replace(/\.md$/, '')))].filter((name) => NAME.test(name)).sort();
  const read = await Promise.all(
    names.map(async (name): Promise<SlashCommand[]> => {
      for (const file of [join(folder, name, 'SKILL.md'), join(folder, `${name}.md`)]) {
        const text = await readFile(file, 'utf8').catch(() => null);

        if (text !== null) return [{ name, description: promptDescription(text), file }];
      }

      return [];
    }),
  );

  return read.flat();
}

/** The commands of `folders`, in their order, the first of one name kept; `unread` hears why a folder gave none. */
export async function commandsOf(folders: readonly string[], unread: (folder: string, error: unknown) => void): Promise<SlashCommand[]> {
  const read = await Promise.all(
    folders.map((folder) =>
      folderCommands(folder).catch((error: unknown) => {
        unread(folder, error);
        return [];
      }),
    ),
  );

  return firstOfName(read.flat());
}

/** `commands` without a later one of the same name. */
export function firstOfName(commands: readonly SlashCommand[]): SlashCommand[] {
  const seen = new Set<string>();

  return commands.filter(({ name }) => !seen.has(name) && seen.add(name));
}
