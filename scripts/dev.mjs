// Runs the game server and the website together, with live reload for both.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';

mkdirSync('dist', { recursive: true });
const run = (cmd, ...args) => spawn('npx', [cmd, ...args], { stdio: 'inherit', shell: process.platform === 'win32' });
const both = [run('wrangler', 'dev', '--port', '8787', '--show-interactive-dev-session=false'), run('vite', '--host')];
const stop = () => both.forEach((p) => p.kill());
both.forEach((p) => p.on('exit', stop));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
