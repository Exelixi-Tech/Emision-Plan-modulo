/**
 * RCV fraccionado (R-100229).
 *
 * Regla estándar: el RCV básico (Daños a personas y a cosas, ramo 18) se cobra completo en la cuota inicial y el
 * resto se divide entre las cuotas. Si Sis2000 marca el plan para el productor que emite, el RCV se reparte parejo.
 *
 * La marca llega por plan en `valrep/planes/v2` (`brcv_fraccionado`, de dbo.fn_rcv_fraccionado en sp_busca_plan_nexus):
 * la misma función que usa el SP de emisión, así pantalla, enlace de pago y recibo coinciden. Se consulta desde el
 * servidor porque de ella sale el monto que se cobra. Fallo seguro: ante cualquier error, regla estándar.
 */
const { fetchPlanesV2 } = require('./planesClient');

const CACHE_TTL_MS = 60_000;
const ERROR_TTL_MS = 15_000;
const QUERY_TIMEOUT_MS = 10_000;
const CACHE_MAX_ENTRIES = 500;
const RAMO_AUTO = 18;
/** Particular. planes/v2 exige tipo de vehículo en el ramo 18. */
const CTIPO_DEFAULT = 1;
const ENTIDAD_PRODUCTOR = 'P';

/** clave de la consulta -> { planes: Promise<Array<{ cplan, brcvFraccionado }>>, expiresAt } */
const cache = new Map();
let loader = defaultLoader;

async function defaultLoader({ meta, ctipo, iplaca }) {
  const { planes } = await fetchPlanesV2(meta, ctipo, iplaca);
  return planes;
}

function texto(v) {
  return String(v ?? '').trim();
}

/**
 * Consulta de planes del productor que emite. Si el canal de la sesión es de otro productor (p. ej. personal interno
 * que eligió uno en el selector), se consulta como ese productor.
 */
function buildConsulta({ cramo, cproductor, ctipo, iplaca, meta }) {
  const productor = texto(cproductor) || texto(meta?.cproductor);
  const mismoProductor = texto(meta?.cproductor) === productor;
  const entidad = mismoProductor && texto(meta?.centidad) && texto(meta?.citem)
    ? { centidad: texto(meta.centidad), citem: texto(meta.citem) }
    : { centidad: ENTIDAD_PRODUCTOR, citem: productor };
  const tipo = parseInt(texto(ctipo), 10);
  return {
    // cproducto filtraría la lista: aquí se buscan todos los planes del productor.
    meta: { ...(meta || {}), cproducto: undefined, cramo, cproductor: productor, ...entidad },
    ctipo: Number.isInteger(tipo) && tipo > 0 ? tipo : CTIPO_DEFAULT,
    iplaca: texto(iplaca).toUpperCase() || 'N',
  };
}

function loadPlanes(consulta) {
  const { meta, ctipo, iplaca } = consulta;
  const key = [meta.cramo, meta.cproductor, meta.centidad, meta.citem, meta.cusuario ?? '', ctipo, iplaca].join('|');
  const hit = cache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.planes;

  const entry = { expiresAt: Date.now() + CACHE_TTL_MS };
  let timer;
  entry.planes = Promise.race([
    loader(consulta),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), QUERY_TIMEOUT_MS);
    }),
  ])
    .then((planes) => (Array.isArray(planes) ? planes : []))
    .catch((err) => {
      console.warn(`[rcvFraccionado] planes/v2 no disponible, se usa la regla estándar: ${err?.message || 'error'}`);
      entry.expiresAt = Date.now() + ERROR_TTL_MS;
      return [];
    })
    .finally(() => clearTimeout(timer));
  if (cache.size >= CACHE_MAX_ENTRIES) cache.clear();
  cache.set(key, entry);
  return entry.planes;
}

/**
 * Productor de la sesión que emite: el elegido en el selector (`state.rcv.cproductor`, es lo que viaja en el
 * cuerpo de /policies/quote), el del canal (`state.metadataCanal.cproductor`) o el del cuerpo de la petición.
 */
function resolveProductorSesion(state, payload) {
  const candidatos = [state?.rcv?.cproductor, state?.metadataCanal?.cproductor, payload?.cproductor];
  return candidatos.find((v) => v != null && String(v).trim() !== '');
}

/**
 * ¿El RCV de este plan (y productor) se reparte parejo entre las cuotas?
 * @param {{ cramo?: number|string, cplan?: string, cproductor?: string|number, ctipo?: number|string,
 *   iplaca?: string, meta?: Record<string, unknown> }} args `ctipo`: tipo de vehículo; `meta`: canal de la sesión
 */
async function isRcvFraccionado({ cramo = RAMO_AUTO, cplan, cproductor, ctipo, iplaca, meta } = {}) {
  try {
    const plan = texto(cplan).toUpperCase();
    const ramo = parseInt(texto(cramo), 10);
    // El parámetro solo existe para el ramo Auto.
    if (!plan || ramo !== RAMO_AUTO) return false;
    const consulta = buildConsulta({ cramo: ramo, cproductor, ctipo, iplaca, meta });
    if (!consulta.meta.cproductor) return false;
    const planes = await loadPlanes(consulta);
    const encontrado = planes.find((p) => texto(p.cplan).toUpperCase() === plan);
    const aplica = encontrado?.brcvFraccionado === true;
    console.log(
      `[rcvFraccionado] plan=${plan} productor=${consulta.meta.cproductor} ctipo=${consulta.ctipo} planes=${planes.length}${encontrado ? '' : ' (plan no encontrado)'} => ${aplica ? 'RCV repartido' : 'regla estándar'}`,
    );
    return aplica;
  } catch (err) {
    console.warn(`[rcvFraccionado] error, se usa la regla estándar: ${err?.message || 'error'}`);
    return false;
  }
}

/**
 * Valor de primaCuotaInicial (o rcvBasicoUsd) a usar: 0 si el plan reparte el RCV entre las cuotas; si no, el original.
 */
async function resolvePrimaCuotaInicial(valor, args = {}) {
  const n = Number(valor);
  if (!Number.isFinite(n) || n <= 0) return valor ?? 0;
  return (await isRcvFraccionado(args)) ? 0 : valor;
}

/** Solo para tests. */
function __setLoaderForTests(fn) {
  loader = typeof fn === 'function' ? fn : defaultLoader;
  cache.clear();
}

module.exports = { resolveProductorSesion, isRcvFraccionado, resolvePrimaCuotaInicial, __setLoaderForTests };
