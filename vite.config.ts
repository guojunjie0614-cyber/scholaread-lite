import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { DEV_ORIGIN } from './electron/dev-server';

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const dev = new URL(DEV_ORIGIN);
const nonce = randomBytes(18).toString('base64');
const scriptPolicy = `script-src 'self' 'nonce-${nonce}';`;

export default defineConfig(({ command }) => ({
  root: r('./renderer'),
  base: './',
  // The React Refresh preamble is an inline script. Only the development
  // server adds a nonce; production keeps the static, self-only script CSP.
  html: command === 'serve' ? { cspNonce: nonce } : {},
  plugins: [
    react(),
    {
      name: 'development-csp',
      apply: 'serve',
      transformIndexHtml: html => html
        .replace("script-src 'self';", scriptPolicy)
        .replace("connect-src 'self' slite:;", `connect-src 'self' slite: ws://${dev.host} ${dev.origin};`),
    },
  ],
  resolve: {
    alias: { '@': r('./renderer/src'), '@shared': r('./shared') },
  },
  server: {
    host: dev.hostname,
    port: Number(dev.port),
    strictPort: true,
    headers: { 'Content-Security-Policy': scriptPolicy + " frame-ancestors 'none'" },
    fs: { allow: [r('.')] },
  },
  build: {
    outDir: r('./dist'),
    emptyOutDir: true,
    target: 'esnext',
    chunkSizeWarningLimit: 4096,
  },
  // pdfjs 的 worker 需要作为独立资源产出
  worker: { format: 'es' },
}));
