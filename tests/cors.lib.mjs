// Ayudantes de las pruebas de CORS: filas de resultado, arranque de index.js REAL en un proceso hijo local y clientes HTTP/polling/WebSocket.
// Todo en 127.0.0.1, puerto libre, sin clave de OpenAI y sin red externa.
import { spawn } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const STG = 'https://deepm8-frontend-git-feature-supabas-285e26-cabotomoons-projects.vercel.app';
export const rows = [];
export const row = (id, desc, ok, obs = '') => { rows.push({ id, ok }); console.log(`${id.padEnd(6)} [${ok ? 'aprobada' : 'FALLIDA '}] ${desc}${obs ? ' | ' + obs : ''}`); };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });

/** Arranca index.js con SOLO las variables indicadas (sin OPENAI_API_KEY ni herencia del entorno del usuario). */
export async function boot(env) {
  const port = await freePort();
  const clean = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP };
  const store = path.join(os.tmpdir(), 'cors-test-usernames-' + port + '.json');
  const proc = spawn(process.execPath, ['index.js'], { cwd: ROOT, env: { ...clean, PORT: String(port), USERNAME_STORE_PATH: store, ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let log = ''; proc.stdout.on('data', (d) => (log += d)); proc.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 60; i++) { try { const r = await fetch(`http://127.0.0.1:${port}/health`); if (r.status === 200) break; } catch { /* arrancando */ } await sleep(250); }
  return { port, log: () => log, stop: () => { try { proc.kill('SIGKILL'); } catch { /* */ } } };
}

const H = (origin) => (origin === undefined ? {} : { Origin: origin });

export async function http(port, p, { method = 'GET', origin, headers = {}, body } = {}) {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { ...H(origin), ...headers, ...(body ? { 'content-type': 'application/json' } : {}) }, body, redirect: 'manual' });
  let json = null; try { json = await r.clone().json(); } catch { /* */ }
  return { status: r.status, acao: r.headers.get('access-control-allow-origin'), acac: r.headers.get('access-control-allow-credentials'), json };
}

/** Handshake Engine.IO v4 por polling (peticion HTTP normal). */
export async function poll(port, origin) {
  const r = await fetch(`http://127.0.0.1:${port}/socket.io/?EIO=4&transport=polling`, { headers: H(origin) });
  const t = await r.text();
  return { status: r.status, acao: r.headers.get('access-control-allow-origin'), openPacket: t.startsWith('0{') };
}

let WS = null;
try { WS = (await import('ws')).default; } catch { WS = null; }
export const hasWs = !!WS;

/** WebSocket crudo con la cabecera Origin elegida (los navegadores la envian siempre; aqui se controla). */
export function wsTry(port, origin) {
  return new Promise((res) => {
    if (!WS) return res({ state: 'sin-ws' });
    const w = new WS(`ws://127.0.0.1:${port}/socket.io/?EIO=4&transport=websocket`, { headers: H(origin) });
    const t = setTimeout(() => { try { w.terminate(); } catch { /* */ } res({ state: 'timeout' }); }, 5000);
    w.on('message', (m) => { if (String(m).startsWith('0{')) { clearTimeout(t); w.close(); res({ state: 'abierto' }); } });
    w.on('unexpected-response', (_q, r) => { clearTimeout(t); res({ state: 'rechazado', status: r.statusCode }); });
    w.on('error', () => { clearTimeout(t); res({ state: 'rechazado' }); });
  });
}
