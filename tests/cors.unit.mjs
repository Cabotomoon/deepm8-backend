// Parte A: resolveAllowedOrigins / createOriginChecker / readOrigin (puras, sin red).
import { resolveAllowedOrigins, createOriginChecker, readOrigin } from '../allowed-origins.js';
import { row, STG } from './cors.lib.mjs';

export function pruebasUnitarias() {
  const R = (ALLOWED_ORIGINS, NODE_ENV) => resolveAllowedOrigins({ ALLOWED_ORIGINS, NODE_ENV });
  const denies = (r) => !r.ok && r.origins.length === 0;
  row('A01', 'ausente => deniega todo', denies(R(undefined)) && R(undefined).reason === 'missing');
  row('A02', 'vacia / solo espacios / solo comas => deniega todo', denies(R('')) && denies(R('   ')) && denies(R(',')) && denies(R(' , ')));
  row('A03', 'origen HTTPS exacto aceptado', R(STG).ok && R(STG).origins[0] === STG);
  row('A04', 'varios origenes, espacios y duplicados normalizados', JSON.stringify(R(` ${STG} , https://a.test , https://a.test `).origins) === JSON.stringify([STG, 'https://a.test']));
  row('A05', 'barra final tolerada y normalizada', R(STG + '/').origins[0] === STG);
  const MALOS = [['A06', 'https://*.vercel.app'], ['A07', '*'], ['A08', 'https://a.test/ruta'], ['A09', 'https://a.test/?x=1'], ['A10', 'https://a.test/#f'], ['A11', 'https://u:p@a.test'], ['A12', 'a.test'], ['A13', '//a.test'], ['A14', 'ftp://a.test'], ['A15', 'https://'], ['A16', 'https://a.test//'], ['A17', 'https://a b.test'], ['A18', 'wss://a.test'], ['A19', 'https://*.a.test'], ['A20', 'https://a.test, *'], ['A21', 'https://a.test,https://b*.test']];
  for (const [id, v] of MALOS) row(id, `entrada invalida "${v}" invalida TODA la configuracion (sin listas parciales)`, denies(R(v, 'development')));
  row('A22', 'http://localhost:5173 aceptado SOLO en development', R('http://localhost:5173', 'development').ok && denies(R('http://localhost:5173', 'production')) && denies(R('http://localhost:5173')) && denies(R('http://localhost:5173', 'Development')));
  row('A23', 'http loopback exige puerto explicito', denies(R('http://localhost', 'development')) && R('http://127.0.0.1:3000', 'development').ok && R('http://[::1]:3000', 'development').ok);
  row('A24', 'http NO loopback rechazado incluso en development', denies(R('http://a.test:80', 'development')) && denies(R('http://192.168.1.10:3000', 'development')) && denies(R('http://localhost.evil.test:3000', 'development')));
  row('A25', 'mezcla valida https + loopback en development', JSON.stringify(R(`${STG},http://localhost:5173`, 'development').origins) === JSON.stringify([STG, 'http://localhost:5173']));
  row('A26', 'la configuracion devuelta esta congelada', Object.isFrozen(R(STG)) && Object.isFrozen(R(STG).origins) && Object.isFrozen(R('')));
  let sinLanzar = true;
  try { for (const v of [null, 0, {}, [], () => 1]) if (!denies(resolveAllowedOrigins({ ALLOWED_ORIGINS: v }))) sinLanzar = false; if (!denies(resolveAllowedOrigins(undefined)) || !denies(resolveAllowedOrigins(null))) sinLanzar = false; } catch { sinLanzar = false; }
  row('A27', 'entradas no cadena no lanzan y deniegan', sinLanzar);
  const ok = createOriginChecker(R(`${STG},https://b.test`));
  row('A28', 'comparacion exacta: autorizado si, resto no', ok(STG) && ok('https://b.test') && !ok(STG + '/') && !ok(STG.toUpperCase()) && !ok(STG + '.evil.test') && !ok('https://evil-' + STG.slice(8)) && !ok('http://' + STG.slice(8)) && !ok(STG + ':443') && !ok('https://x.' + STG.slice(8)));
  row('A29', 'ausente, vacio, "null" y no cadena nunca se permiten', !ok(undefined) && !ok(null) && !ok('') && !ok('null') && !ok(0) && !ok({}) && !ok([STG]));
  const nada = createOriginChecker(R(''));
  row('A30', 'checker con configuracion denegada no permite nada', !nada(STG) && !createOriginChecker(undefined)(STG));
  row('A31', 'readOrigin: solo una cadena es valida', readOrigin({ origin: STG }) === STG && readOrigin({ origin: [STG] }) === undefined && readOrigin({}) === undefined && readOrigin(undefined) === undefined);
}
