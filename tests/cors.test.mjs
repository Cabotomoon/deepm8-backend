// Pruebas de CORS y handshake del backend. Ejecuta, en orden:
//  A) cors.unit.mjs    resolveAllowedOrigins / createOriginChecker (puras, sin red)
//  B) cors.server.mjs  index.js REAL en un proceso hijo local, con HTTP, preflight, polling y WebSocket
//  C) configuraciones sin origenes validos y desarrollo local controlado
// Todo en 127.0.0.1, sin clave de OpenAI y sin red externa.   Uso: node tests/cors.test.mjs
import { pruebasUnitarias } from './cors.unit.mjs';
import { pruebasServidor } from './cors.server.mjs';
import { boot, http, poll, wsTry, row, rows, sleep, STG, hasWs } from './cors.lib.mjs';

const ws = (x) => x.state === 'rechazado' || x.state === 'sin-ws';
try {
  row('A00', 'el paquete "ws" esta disponible para probar el handshake WebSocket', hasWs);
  pruebasUnitarias();
  await pruebasServidor();
  const CASOS = [['C01', {}, 'ausente'], ['C02', { ALLOWED_ORIGINS: '' }, 'vacia'], ['C03', { ALLOWED_ORIGINS: 'https://*.vercel.app' }, 'con comodin'], ['C04', { ALLOWED_ORIGINS: STG + '/ruta' }, 'con ruta'], ['C05', { ALLOWED_ORIGINS: 'http://localhost:5173' }, 'http loopback sin development'], ['C06', { NODE_ENV: 'production', ALLOWED_ORIGINS: 'http://localhost:5173' }, 'http loopback en production']];
  for (const [id, env, why] of CASOS) {
    const s = await boot(env);
    try {
      const hh = await http(s.port, '/health'); const ho = await http(s.port, '/health', { origin: STG }); const hl = await http(s.port, '/health', { origin: 'http://localhost:5173' });
      const pw = await poll(s.port, STG); const ww = await wsTry(s.port, STG);
      row(id, `ALLOWED_ORIGINS ${why}: deniega TODO origen (HTTP 403, polling y WebSocket rechazados); /health sin Origin sigue publico`, hh.status === 200 && ho.status === 403 && hl.status === 403 && pw.status !== 200 && ws(ww) && /NONE/.test(s.log()), JSON.stringify({ sinOrigin: hh.status, conOrigin: ho.status, localhost: hl.status, polling: pw.status, ws: ww.state }));
    } finally { s.stop(); await sleep(300); }
  }
  const d = await boot({ NODE_ENV: 'development', ALLOWED_ORIGINS: 'http://localhost:5173,' + STG });
  try {
    const dl = await http(d.port, '/health', { origin: 'http://localhost:5173' }); const dx = await http(d.port, '/health', { origin: 'http://localhost:9999' });
    const wd = await wsTry(d.port, 'http://localhost:5173'); const wdx = await wsTry(d.port, 'http://localhost:9999');
    row('C10', 'development: http://localhost:5173 autorizado (HTTP y WebSocket); otro puerto de localhost NO', dl.status === 200 && dl.acao === 'http://localhost:5173' && dx.status === 403 && wd.state === 'abierto' && ws(wdx), JSON.stringify({ ok: dl.status, otroPuerto: dx.status, ws: wd.state, wsOtro: wdx.state }));
  } finally { d.stop(); }
} catch (e) { row('Z-ERR', 'error de la prueba', false, String(e && e.message).slice(0, 160)); }
const okN = rows.filter((r) => r.ok).length;
console.log(`\nRESUMEN cors: aprobadas=${okN} falladas=${rows.length - okN} total=${rows.length}`);
process.exit(okN === rows.length ? 0 : 1);
