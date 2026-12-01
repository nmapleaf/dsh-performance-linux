#!/usr/bin/env node
/**
 * Build both halves of the bundle.
 *
 * Host: `src/host.ts` → `lib/host.js`, an ES module for Node (no dependencies).
 * Client: `src/client.tsx` → `lib/client.js`, a browser artifact registering the
 * lazy factory `window.__ModuleLoader__.load({ id: <package name>, factory })`.
 */
import { build } from 'esbuild'
import { readFile } from 'node:fs/promises'
import { mkdir } from 'node:fs/promises'

const pkg = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'))
const dev = process.argv.includes('--dev')

await mkdir(new URL('./lib/', import.meta.url), { recursive: true })

const common = {
  bundle: true,
  logLevel: 'info',
  sourcemap: dev ? 'inline' : false,
  minify: !dev,
  legalComments: 'none',
}

await build({
  ...common,
  entryPoints: ['src/host.ts'],
  outfile: 'lib/host.js',
  platform: 'node',
  format: 'esm',
  target: 'node22',
})

await build({
  ...common,
  entryPoints: ['src/client.tsx'],
  outfile: 'lib/client.js',
  platform: 'browser',
  format: 'cjs',
  target: 'chrome120',
  jsx: 'automatic',
  loader: { '.css': 'text' },
  external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/*'],
  banner: {
    js: [
      `window.__ModuleLoader__.load({`,
      `  id: ${JSON.stringify(pkg.name)},`,
      `  factory(require) {`,
      `    "use strict";`,
      `    const module = { exports: {} };`,
      `    const exports = module.exports;`,
    ].join('\n'),
  },
  footer: {
    js: ['    return module.exports;', '  }', '});'].join('\n'),
  },
})
