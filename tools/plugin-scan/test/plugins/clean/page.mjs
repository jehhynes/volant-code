// Week log's page module, as tools/plugin-page.mjs would build it: it reads the page's own Preact and parts from `globalThis.volant`. Its app
// lists the work items its `summary` route gives for the environment chosen, by day, each opening its work item, and copies them as a standup.
const { h, useEffect, useState, copyText } = globalThis.volant;

const CSS = `
.week-log { padding: 12px 16px; overflow: auto; height: 100%; box-sizing: border-box; }
.week-log header { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; flex-wrap: wrap; }
.week-log header p { margin: 0; flex: 1; min-width: 12em; }
.week-log h2 { margin: 0 0 6px; font-size: inherit; color: var(--muted); }
.week-log ul { list-style: none; margin: 0 0 16px; padding: 0; }
.week-log li { display: flex; gap: 8px; align-items: baseline; padding: 4px 0; border-top: 1px solid var(--border); }
.week-log li .ref { color: var(--muted); flex: none; font-variant-numeric: tabular-nums; }
.week-log li button { all: unset; cursor: pointer; overflow-wrap: anywhere; }
.week-log li button:hover { text-decoration: underline; }
`;

const dayOf = (time) => new Date(time).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });

function WeekLog({ host, environment, projects }) {
  const [read, setRead] = useState(null);

  useEffect(() => {
    let current = true;

    host.call('summary', {}, environment.address).then(
      (value) => current && setRead({ value }),
      (error) => current && setRead({ error: error.message }),
    );
    return () => void (current = false);
  }, [environment.address, projects.join('\n')]);

  if (read === null) return h('div', { class: 'week-log' }, h('p', { class: 'secondary' }, 'Reading…'));
  if (read.error !== undefined) return h('div', { class: 'week-log' }, h('p', { class: 'error' }, read.error));

  const { days, items } = read.value;
  const byDay = new Map();

  for (const item of [...items].sort((a, b) => b.doneAt - a.doneAt)) byDay.set(dayOf(item.doneAt), [...(byDay.get(dayOf(item.doneAt)) ?? []), item]);

  const standup = [...byDay].map(([day, done]) => `${day}\n${done.map((item) => `- ${item.title}${item.ref === null ? '' : ` (${item.ref})`}`).join('\n')}`).join('\n\n');

  return h(
    'div',
    { class: 'week-log' },
    h('header', null, h('p', { class: 'secondary', id: 'lede' }, items.length === 0 ? `Nothing done in the last ${days} days.` : `${items.length} done in the last ${days} days.`), h('button', { type: 'button', class: 'dialog-button', disabled: items.length === 0, onClick: () => void copyText(standup) }, 'Copy standup')),
    ...[...byDay].map(([day, done]) =>
      h('section', null, h('h2', null, `${day} · ${done.length}`), h('ul', null, ...done.map((item) => h('li', null, h('span', { class: 'ref' }, item.ref ?? `w${item.id}`), h('button', { type: 'button', onClick: () => host.openWorkItem(environment.address, item.id) }, item.title))))),
    ),
  );
}

export default function start(host) {
  host.style(CSS);

  return { App: (props) => h(WeekLog, { ...props, host }) };
}
