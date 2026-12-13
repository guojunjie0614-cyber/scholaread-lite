import { execFileSync, spawn } from 'node:child_process';
import electron from 'electron';
import { createMacApp } from './create-mac-app.mjs';

const env = { ...process.env, NODE_ENV: 'production' };
delete env.ELECTRON_RUN_AS_NODE;
delete env.VITE_DEV_SERVER_URL;

if (process.platform === 'darwin') {
  execFileSync('/usr/bin/open', [createMacApp({ reuse: true })], { stdio: 'inherit', env });
} else {
  const child = spawn(electron, ['.'], { stdio: 'inherit', env });
  child.on('error', error => { console.error(error); process.exitCode = 1; });
  child.on('exit', code => { process.exitCode = code ?? 1; });
}
