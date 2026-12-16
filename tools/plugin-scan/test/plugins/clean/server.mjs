// Week log's server half: its `summary` route lists the calling page's work items done in the last `days` days.
const DAY_MS = 24 * 60 * 60 * 1000;

export default {
  create(settings, ports) {
    const days = Number.isInteger(settings.days) ? settings.days : 7;

    ports.log.info(`lists ${days} days`);
    return {
      routes: {
        async summary(_input, call) {
          const items = await call.workItems.list({ groups: ['done'], since: Date.now() - days * DAY_MS });

          return { days, items: items.map(({ id, title, project, ticket, doneAt }) => ({ id, title, project, ref: ticket?.ref ?? null, doneAt })) };
        },
      },
    };
  },
};
