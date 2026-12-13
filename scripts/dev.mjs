import { spawn } from 'node:child_process';
import { once } from 'node:events';
import electron from 'electron';
import { createServer } from 'vite';
import { DEV_ORIGIN } from '../electron/dev-server.ts';

// Own the listener: a TCP probe can mistake another process for our renderer.
const server = await createServer();
try {
  await server.listen();
  if (!server.resolvedUrls?.local.includes(DEV_ORIGIN + '/')) {
    throw new Error('Vite did not bind the expected development origin.');
  }
  server.printUrls();
  await import('./build-main.mjs');

  const env = { ...process.env, NODE_ENV: 'development', VITE_DEV_SERVER_URL: DEV_ORIGIN };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electron, ['.'], { stdio: 'inherit', env });
  const stop = () => child.kill('SIGTERM');
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const [code] = await once(child, 'exit');
  process.exitCode = code ?? 1;
} finally {
  await server.close();
}
// An early renderer close can leave Vite's in-flight scanner with a late
// file watcher. The server has been closed; preserve the desktop exit code.
process.exit();
