const tickets = [
  'Keep the selected project when the page reloads',
  'Show the last successful sync in Settings',
  'Check the session list at phone width',
].map((title, index) => {
  const number = String(index + 101);

  return {
    sourceKey: number, ref: '#' + number, number, repo: '', sourceId: null, title,
    url: 'https://example.invalid/tickets/' + number,
    assigned: index !== 2, pool: index === 2, sortAt: null, enteredAt: null,
  };
});

export default {
  sources: [{
    kind: 'sample',
    label: 'Sample tickets',
    settings: { fields: [], parse: () => ({ value: {}, issues: [] }) },
    create: (name) => ({
      name,
      poll: async () => ({ tickets }),
      context: async (ticket) => ({ context: ticket.title }),
    }),
  }],
};
