// Builds a plugin's page module for Volant Code: one bundled ES module whose `@volant/page`, `preact`, `preact/hooks` and
// `preact/jsx-runtime` read the page's own (packages/web/src/plugins/exports.ts, which the page puts on `globalThis.volant`), so the
// plugin renders with the page's Preact. Its `.css` imports come as text, for `host.style`. Copy it into a plugin of its own repository.
import esbuild from 'esbuild';

const SHARED = /^(?:@volant\/page|preact|preact\/hooks|preact\/jsx-runtime)$/;

/** Resolves the page's modules to the page's object, which esbuild bundles as CommonJS, so each named import reads it at run time. */
export const volantPage = {
  name: 'volant-page',
  setup(build) {
    build.onResolve({ filter: SHARED }, () => ({ path: 'volant-page', namespace: 'volant-page' }));
    build.onLoad({ filter: /.*/, namespace: 'volant-page' }, () => ({ contents: 'module.exports = globalThis.volant;', loader: 'js' }));
  },
};

/** Bundles `entry` (the page module's source) into `outfile`, an ES module. */
export function buildPage(entry, outfile) {
  return esbuild.build({ entryPoints: [entry], outfile, bundle: true, format: 'esm', platform: 'browser', target: 'es2022', jsx: 'automatic', jsxImportSource: 'preact', loader: { '.css': 'text' }, plugins: [volantPage], logLevel: 'warning' });
}
