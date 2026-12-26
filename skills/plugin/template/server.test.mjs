// Run with `node --test`. Replace the recorded answer with one of the service's, without personal or customer data.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import plugin, { contextFrom, ticketsFrom } from './server.mjs';

const RECORDED = [
  { id: 7, key: 'T-7', title: 'Login fails', url: 'https://tracker.example.com/T-7', assignee: 'me', status: 'Open', description: 'On Safari.', comments: [{ author: 'Ana', text: 'Also on iOS.' }] },
  { id: 8, key: 'T-8', title: 'Old report', url: 'https://tracker.example.com/T-8', assignee: 'me', status: 'Closed' },
  { id: 9, key: 'T-9', title: 'Export', url: 'https://tracker.example.com/T-9', assignee: 'ana', status: 'Open' },
];
const CONFIG = { user: 'me', statuses: ['Open'] };

test("only the operator's tickets in a chosen status are assigned", () => {
  assert.deepEqual(ticketsFrom(RECORDED, CONFIG).map((ticket) => [ticket.ref, ticket.assigned]), [['T-7', true], ['T-8', false], ['T-9', false]]);
});

test("a ticket's context holds its title, description and comments", () => {
  assert.equal(contextFrom(RECORDED[0]), 'T-7: Login fails\n\nOn Safari.\n\nAna: Also on iOS.');
});

test('settings name each key at fault', () => {
  const { parse } = plugin.sources[0].settings;

  assert.deepEqual(parse({}).issues.map((issue) => issue.path), ['user', 'statuses']);
  assert.deepEqual(parse(CONFIG), { value: CONFIG, issues: [] });
});

test("an address left out is the manifest's default", () => {
  const { fields } = JSON.parse(readFileSync(new URL('volant-plugin.json', import.meta.url), 'utf8'));

  assert.equal(plugin.parse({}).value.url, fields.find((field) => field.key === 'url').default);
});

test('the key is sent only over HTTPS or to this computer', () => {
  const refused = (url) => plugin.parse({ url }).issues.length > 0;

  assert.deepEqual(['https://tracker.example.com', 'http://127.0.0.1:8080', 'http://tracker.example.com', 'tracker'].map(refused), [false, false, true, true]);
});
