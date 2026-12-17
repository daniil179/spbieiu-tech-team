import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const processes = [
  'server/index.mjs',
  'node_modules/vite/bin/vite.js'
].map((script) => spawn(process.execPath, [fileURLToPath(new URL(script, root))], {
  cwd: fileURLToPath(root),
  stdio: 'inherit'
}));

let stopping = false;
function shutdown(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of processes) {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
}
for (const child of processes) {
  child.once('error', (error) => {
    console.error(error.message);
    shutdown(1);
  });
  child.once('exit', (code) => shutdown(code ?? 0));
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
