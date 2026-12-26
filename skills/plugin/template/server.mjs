// A read-only ticket source for My tracker, without a build step. Replace what is marked REPLACE.

const TIMEOUT_MS = 30_000;

/** REPLACE: the address's `default` in volant-plugin.json, which settings leave out while the operator keeps it. */
const DEFAULT_URL = 'https://tracker.example.com';

/**
 * The service's address and the plugin's secrets, which `create` gives. The key goes only to the address in the plugin's settings, which the
 * operator saves, never to one a source names; it is read at each use, so a key entered or changed later is used at once.
 */
let service = { url: null, secret: () => null };

/** Whether the key may travel to `url`: over HTTPS, or to this computer. */
const safe = (url) => URL.canParse(url) && (new URL(url).protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname));

/** One read of the service: its answer as JSON; throws with what the operator can act on, and never with the key. */
async function read(path) {
  const key = service.secret('apiKey');

  if (!key) throw new Error('My tracker has no API key. Enter it in Settings › Plugins › My tracker.');

  let response;

  try {
    // REPLACE: how the service takes its key. A redirect is refused, since it could carry the key to another site.
    response = await fetch(new URL(path, service.url), { headers: { Authorization: `Bearer ${key}` }, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    throw new Error(`My tracker did not answer: ${error.cause?.message ?? error.message}`);
  }

  if (response.status === 401 || response.status === 403) throw new Error('My tracker refused the API key. Enter a current one in Settings › Plugins › My tracker.');
  if (!response.ok) throw new Error(`My tracker answered ${response.status} for ${path}.`);

  return response.json();
}

/** REPLACE: the service's tickets as Volant Code reads them. `assigned` is the operator's own; a ticket is never both `assigned` and `pool`. */
export function ticketsFrom(items, config) {
  return items.map((item) => ({
    sourceKey: String(item.id),
    ref: item.key,
    repo: '',
    sourceId: String(item.id),
    title: item.title,
    url: item.url,
    assigned: item.assignee === config.user && config.statuses.includes(item.status),
    pool: false,
    sortAt: null,
    enteredAt: null,
  }));
}

/** REPLACE: the ticket's text for triage and the session's prompt. */
export function contextFrom(item) {
  const comments = (item.comments ?? []).map((comment) => `${comment.author}: ${comment.text}`);

  return [`${item.key}: ${item.title}`, item.description ?? '', ...comments].filter((part) => part !== '').join('\n\n');
}

/** Every page of the operator's open tickets. A poll must be complete, because a ticket missing from it is no longer the operator's. */
async function openTickets(config) {
  const items = [];

  // REPLACE: the service's list request and its paging.
  for (let page = 1; page !== null; ) {
    const answer = await read(`/api/tickets?assignee=${encodeURIComponent(config.user)}&page=${page}`);

    items.push(...answer.items);
    page = answer.nextPage ?? null;
  }

  return items;
}

const text = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);

const source = {
  // REPLACE: lowercase letters, digits and hyphens; settings.json names it as the source's kind.
  kind: 'my-tracker',
  label: 'My tracker',
  settings: {
    fields: [
      { key: 'user', label: 'User', type: 'text', help: 'Your user name, whose tickets are yours.' },
      { key: 'statuses', label: 'Statuses', type: 'list', help: 'One per line. A ticket of yours in one of these is work.' },
    ],
    parse(options) {
      const user = text(options.user);
      const statuses = Array.isArray(options.statuses) ? options.statuses.filter((status) => text(status) !== null) : [];
      const issues = [
        ...(user === null ? [{ path: 'user', text: 'must be set.' }] : []),
        ...(statuses.length === 0 ? [{ path: 'statuses', text: 'must name at least one status.' }] : []),
      ];

      return issues.length > 0 ? { value: null, issues } : { value: { user, statuses }, issues: [] };
    },
  },
  // What `poll` or `context` throws shows as the source's error.
  create: (name, config) => ({
    name,
    poll: async () => ({ tickets: ticketsFrom(await openTickets(config), config) }),
    context: async (ticket) => ({ context: contextFrom(await read(`/api/tickets/${encodeURIComponent(ticket.sourceKey)}`)) }),
  }),
};

export default {
  sources: [source],
  parse: ({ url = DEFAULT_URL, ...options }) => (safe(url) ? { value: { ...options, url }, issues: [] } : { value: null, issues: [{ path: 'url', text: 'must be an https address, or one on this computer.' }] }),
  create: (settings, ports) => {
    service = { url: settings.url, secret: ports.secret };
    return {};
  },
};
