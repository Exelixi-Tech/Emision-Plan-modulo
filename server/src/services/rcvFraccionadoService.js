/**
 * Parámetro "RCV fraccionado" (R-100229).
 *
 * Regla estándar: el RCV básico (Daños a personas y a cosas, ramo 18) se cobra completo en la cuota inicial
 * y el resto se divide entre las cuotas. Si el plan (y productor) está en la fila de Sis2000
 *   macatvalores: cdominio='COTIZAUTO_PARAM', cvalor='RCV_FRACCIONADO', bactivo=1
 * con xdescripcion = {"planes":[{"cramo":18,"cplan":"BUSES","productores":[628]}]},
 * el RCV se reparte parejo entre todas las cuotas. `productores` ausente o vacío = cualquier productor.
 *
 * Misma semántica que dbo.fn_rcv_fraccionado. Solo lectura. Fallo seguro: ante cualquier error devuelve
 * false (comportamiento estándar).
 */
const { getSis2000Pool, sql } = require('./sis2000Pool');

const CACHE_TTL_MS = 60_000;
const ERROR_TTL_MS = 15_000;
const QUERY_TIMEOUT_MS = 3_000;

let cache = null; // { planes: [...], expiresAt }
let inflight = null;
let loader = defaultLoader;

async function defaultLoader() {
  const pool = await getSis2000Pool();
  const req = pool.request();
  req.input('cdominio', sql.VarChar(30), 'COTIZAUTO_PARAM');
  req.input('cvalor', sql.VarChar(30), 'RCV_FRACCIONADO');
  const result = await req.query(
    'SELECT xdescripcion FROM macatvalores WHERE cdominio = @cdominio AND cvalor = @cvalor AND bactivo = 1',
  );
  return result?.recordset?.[0]?.xdescripcion ?? null;
}

function normPlan(v) {
  return String(v ?? '').replace(/\s+/g, '').toUpperCase();
}

function normProductor(v) {
  const s = String(v ?? '').trim();
  if (s === '') return '';
  const n = Number(s);
  return Number.isFinite(n) ? String(n) : s.toUpperCase();
}

/** Parseo defensivo: devuelve [{ cramo, cplan, productores:Set|null }] o lanza si el JSON es inválido. */
function parseParametro(raw) {
  if (raw == null || String(raw).trim() === '') return [];
  const json = JSON.parse(String(raw));
  const planes = Array.isArray(json?.planes) ? json.planes : [];
  const out = [];
  for (const p of planes) {
    if (!p || typeof p !== 'object') continue;
    const cramo = parseInt(String(p.cramo ?? ''), 10);
    const cplan = normPlan(p.cplan);
    if (!Number.isFinite(cramo) || !cplan) continue;
    const prods = Array.isArray(p.productores)
      ? p.productores.map(normProductor).filter((x) => x !== '')
      : [];
    out.push({ cramo, cplan, productores: prods.length > 0 ? new Set(prods) : null });
  }
  return out;
}

async function loadPlanes() {
  const now = Date.now();
  if (cache && cache.expiresAt > now) return cache.planes;
  if (inflight) return inflight;
  inflight = (async () => {
    let timer;
    try {
      const raw = await Promise.race([
        loader(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('timeout')), QUERY_TIMEOUT_MS);
        }),
      ]);
      const planes = parseParametro(raw);
      cache = { planes, expiresAt: Date.now() + CACHE_TTL_MS };
      return planes;
    } catch (err) {
      console.warn(`[rcvFraccionado] parámetro no disponible, se usa la regla estándar: ${err?.message || 'error'}`);
      cache = { planes: [], expiresAt: Date.now() + ERROR_TTL_MS };
      return [];
    } finally {
      clearTimeout(timer);
      inflight = null;
    }
  })();
  return inflight;
}

/**
 * ¿El RCV de este plan (y productor) se reparte parejo entre las cuotas?
 * @param {{ cramo?: number|string, cplan?: string, cproductor?: string|number }} args
 */
async function isRcvFraccionado({ cramo = 18, cplan, cproductor } = {}) {
  try {
    const plan = normPlan(cplan);
    if (!plan) return false;
    const ramo = parseInt(String(cramo ?? 18), 10);
    const planes = await loadPlanes();
    const prod = normProductor(cproductor);
    return planes.some(
      (p) => p.cramo === ramo && p.cplan === plan && (!p.productores || (prod !== '' && p.productores.has(prod))),
    );
  } catch {
    return false;
  }
}

/**
 * Valor de primaCuotaInicial (o rcvBasicoUsd) a usar: 0 si el plan está en el parámetro; si no, el original.
 */
async function resolvePrimaCuotaInicial(valor, { cramo = 18, cplan, cproductor } = {}) {
  const n = Number(valor);
  if (!Number.isFinite(n) || n <= 0) return valor ?? 0;
  return (await isRcvFraccionado({ cramo, cplan, cproductor })) ? 0 : valor;
}

/** Solo para tests. */
function __setLoaderForTests(fn) {
  loader = typeof fn === 'function' ? fn : defaultLoader;
  cache = null;
  inflight = null;
}

module.exports = { isRcvFraccionado, resolvePrimaCuotaInicial, parseParametro, __setLoaderForTests };
