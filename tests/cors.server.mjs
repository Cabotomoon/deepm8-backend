// Parte B: index.js REAL con ALLOWED_ORIGINS valido, atacado por HTTP, preflight, polling y WebSocket.
import { boot, http, poll, wsTry, row, STG } from './cors.lib.mjs';

const MALOS = ['https://evil.test', STG + '.evil.test', 'https://evil-' + STG.slice(8), 'http://' + STG.slice(8), 'null', 'not a url', 'https://x.' + STG.slice(8), STG + '/'];
const L = (i) => String.fromCharCode(97 + i);
const rechazadoWs = (x) => x.state === 'rechazado' || x.state === 'sin-ws';

export async function pruebasServidor() {
  const srv = await boot({ ALLOWED_ORIGINS: STG });
  const p = srv.port;
  try {
    row('B00', 'el servidor arranca con ALLOWED_ORIGINS valido (1 origen)', /Allowed origins: 1 configured/.test(srv.log()));
    const h0 = await http(p, '/health');
    row('B01', '/health sin Origin: 200 publico, IA deshabilitada, sin cabeceras CORS', h0.status === 200 && h0.json && h0.json.status === 'ok' && h0.json.ai === 'disabled' && h0.acao === null, JSON.stringify({ s: h0.status, ai: h0.json && h0.json.ai }));
    const h1 = await http(p, '/health', { origin: STG });
    row('B02', '/health con Origin autorizado: 200 con CORS exacto y credentials', h1.status === 200 && h1.acao === STG && h1.acac === 'true', JSON.stringify({ acao: h1.acao }));
    for (const [i, o] of MALOS.entries()) {
      const h = await http(p, '/health', { origin: o });
      row('B03' + L(i), `/health con Origin no autorizado (${o.slice(0, 40)}): 403, sin CORS y sin ejecutar el handler`, h.status === 403 && h.acao === null && h.json && h.json.error === 'Origin not allowed' && h.json.status === undefined, 'status=' + h.status);
    }
    const h2 = await http(p, '/health', { origin: '' });
    row('B04', '/health con Origin vacio: 403', h2.status === 403 && h2.acao === null, 'status=' + h2.status);
    const pf = await http(p, '/api/chat', { method: 'OPTIONS', origin: STG, headers: { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' } });
    row('B05', 'preflight con Origin autorizado: 204 con cabeceras CORS exactas', pf.status === 204 && pf.acao === STG && pf.acac === 'true', JSON.stringify({ s: pf.status, acao: pf.acao }));
    for (const [i, o] of MALOS.slice(0, 4).entries()) {
      const q = await http(p, '/api/chat', { method: 'OPTIONS', origin: o, headers: { 'Access-Control-Request-Method': 'POST' } });
      row('B06' + L(i), `preflight con Origin no autorizado (${o.slice(0, 36)}): 403 sin CORS`, q.status === 403 && q.acao === null, 'status=' + q.status);
    }
    const body = JSON.stringify({ messages: [{ role: 'user', content: 'hola' }] });
    const c1 = await http(p, '/api/chat', { method: 'POST', origin: STG, body });
    row('B07', 'POST /api/chat autorizado sin clave de OpenAI: 503 AI_NOT_CONFIGURED (IA deshabilitada intacta)', c1.status === 503 && c1.json && c1.json.code === 'AI_NOT_CONFIGURED', JSON.stringify({ s: c1.status, code: c1.json && c1.json.code }));
    const c2 = await http(p, '/api/chat', { method: 'POST', origin: 'https://evil.test', body });
    row('B08', 'POST /api/chat con Origin no autorizado: 403 (no llega al handler)', c2.status === 403 && (!c2.json || c2.json.code === undefined), 'status=' + c2.status);
    const c3 = await http(p, '/api/chat', { method: 'POST', body });
    row('B09', 'POST /api/chat sin Origin (no navegador): llega al handler, 503 sin clave', c3.status === 503 && c3.json && c3.json.code === 'AI_NOT_CONFIGURED', 'status=' + c3.status);
    const u = await http(p, '/api/users/username?userId=u1', { origin: 'https://evil.test' });
    row('B10', 'GET /api/users/username con Origin no autorizado: 403', u.status === 403, 'status=' + u.status);
    const n404 = await http(p, '/no-existe', { origin: STG });
    row('B11', 'ruta inexistente con Origin autorizado: 404 normal', n404.status === 404, 'status=' + n404.status);
    const pa = await poll(p, STG);
    row('B12', 'polling con Origin autorizado: handshake Engine.IO abierto (200) y CORS exacto', pa.status === 200 && pa.openPacket && pa.acao === STG, JSON.stringify(pa));
    const pn = await poll(p, undefined);
    row('B13', 'polling SIN Origin: rechazado (allowRequest)', pn.status !== 200 && !pn.openPacket, JSON.stringify(pn));
    for (const [i, o] of MALOS.entries()) {
      const x = await poll(p, o);
      row('B14' + L(i), `polling con Origin no autorizado (${o.slice(0, 36)}): rechazado`, x.status !== 200 && !x.openPacket && x.acao === null, 'status=' + x.status);
    }
    const wa = await wsTry(p, STG);
    row('B15', 'WebSocket con Origin autorizado: handshake abierto', wa.state === 'abierto', JSON.stringify(wa));
    const wn = await wsTry(p, undefined);
    row('B16', 'WebSocket SIN Origin: rechazado', rechazadoWs(wn), JSON.stringify(wn));
    for (const [i, o] of MALOS.entries()) {
      const x = await wsTry(p, o);
      row('B17' + L(i), `WebSocket con Origin no autorizado (${o.slice(0, 36)}): rechazado`, rechazadoWs(x), JSON.stringify(x));
    }
    const wl = await wsTry(p, 'http://localhost:5173');
    row('B18', 'WebSocket desde localhost NO autorizado (no hay lista por defecto): rechazado', rechazadoWs(wl), JSON.stringify(wl));
  } finally { srv.stop(); }
}
