// A fixture included plugin, off by default: its `reading` route answers its `scale` setting.
export default {
  create(settings) {
    const scale = Number.isInteger(settings.scale) ? settings.scale : 1;

    return { routes: { reading: async () => ({ scale }) } };
  },
};
