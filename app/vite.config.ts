import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { loadEnv, type Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { contentSecurityPolicy } from './src/policy.ts';

/** Writes the Content-Security-Policy for this build's configuration into index.html. */
function csp(env: Record<string, string>): Plugin {
  return {
    name: 'firstheld-csp',
    apply: 'build',
    transformIndexHtml: () => [
      { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: contentSecurityPolicy(env) }, injectTo: 'head-prepend' },
    ],
  };
}

/** Generates sw.js: precaches the app shell (entry chunk, its static imports, CSS, icons). */
function serviceWorker(): Plugin {
  const statics = [
    './',
    'index.html',
    'manifest.webmanifest',
    'favicon.svg',
    'icons/icon-192.png',
    'icons/icon-512.png',
    'icons/apple-touch-icon.png',
  ];
  return {
    name: 'firstheld-sw',
    apply: 'build',
    generateBundle(_options, bundle) {
      const shell = new Set<string>();
      const visit = (name: string) => {
        const c = bundle[name];
        if (c?.type !== 'chunk' || shell.has(name)) return;
        shell.add(name);
        for (const css of c.viteMetadata?.importedCss ?? []) shell.add(css);
        for (const dep of c.imports) visit(dep);
      };
      for (const [name, c] of Object.entries(bundle)) if (c.type === 'chunk' && c.isEntry) visit(name);
      const precache = [...statics, ...[...shell].sort()];
      const template = readFileSync(new URL('./build/sw.template.js', import.meta.url), 'utf8');
      const version = createHash('sha256').update(template).update(precache.join('\n')).digest('hex').slice(0, 12);
      const source = template.replace('__VERSION__', version).replace('__PRECACHE__', JSON.stringify(precache));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  return {
    // relative asset URLs: the same build works at a domain root or under a sub-path (GitHub Pages)
    base: './',
    plugins: [react(), csp(env), serviceWorker()],
    build: { target: 'es2022', sourcemap: true, chunkSizeWarningLimit: 6000 },
    test: {
      environment: 'node',
      include: ['test/**/*.test.ts'],
      testTimeout: 30_000,
    },
  };
});
