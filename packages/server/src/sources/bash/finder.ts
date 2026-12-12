/** Finds the bash that runs source commands, from the server's environment and a check that a file exists: a path, or `bash` on PATH. */
export type FindBash = (env: NodeJS.ProcessEnv, exists: (path: string) => boolean) => string;
