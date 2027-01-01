/**
 * Bundle the Cloudflare Worker entry (Workers + Durable Object SQLite) into dist/worker.
 * Route modules import `Router` from "express"; for the Worker build that resolves to the
 * Fetch-based shim in worker/express-lite.ts. Node builtins stay external and are provided
 * by the workers `nodejs_compat` compatibility flag.
 */
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { builtinModules } from 'node:module';

const nodeBuiltins = new Set(
  builtinModules.filter((name) => !name.startsWith('_')).map((name) => name.replace(/^node:/, '')),
);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shimPath = path.join(root, 'worker', 'express-lite.ts');

const result = await build({
  entryPoints: [path.join(root, 'worker', 'entry.ts')],
  outfile: path.join(root, 'dist', 'worker', 'entry.js'),
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  minify: true,
  legalComments: 'none',
  // Some bundled CJS dependencies call require() for Node builtins. The Workers runtime is
  // ESM-only, so give esbuild's require helper a real Node-compatible require to delegate to.
  banner: {
    js: "import { createRequire as __writerCreateRequire } from 'node:module'; const require = __writerCreateRequire('/dist/worker/entry.js');",
  },
  conditions: ['workerd', 'worker', 'browser', 'import', 'default'],
  mainFields: ['browser', 'module', 'main'],
  external: ['node:*', 'cloudflare:*'],
  plugins: [
    {
      name: 'express-lite-alias',
      setup(buildApi) {
        buildApi.onResolve({ filter: /^express$/ }, () => ({ path: shimPath }));
        // Bare Node builtin imports from CJS dependencies (e.g. postcss -> "path") become
        // explicit node:* externals supplied by the nodejs_compat flag at runtime.
        buildApi.onResolve({ filter: /^[a-zA-Z][a-zA-Z0-9_/-]*$/ }, (args) => {
          if (nodeBuiltins.has(args.path)) return { path: `node:${args.path}`, external: true };
          return null;
        });
      },
    },
  ],
  logLevel: 'info',
});

if (result.errors.length > 0) {
  process.exit(1);
}
console.log('Worker bundle written to dist/worker/entry.js');
