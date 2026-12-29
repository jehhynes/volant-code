// The English names of the list's groups and marks alone, for the browser extension, which runs on GitHub's pages and carries neither i18next nor
// every other text, and for telling the server's English from a mark's name.
import state from './en/state.json' with { type: 'json' };

export type StateKey = keyof typeof state;

export const stateText = (key: StateKey): string => state[key];
