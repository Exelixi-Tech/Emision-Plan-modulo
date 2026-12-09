/**
 * Lista de productos para el selector del panel de scoring (solo lectura, sin backend nuevo en Sis2000).
 * Fuentes: listas LAMUNDIAL_PRODUCTOS_* (+ ramo de RAMO_BY_KIND) y, si se pasan, los planes del catálogo
 * por ramo (fetchPlanesV2) que traen cproducto.
 */
const NOMBRES_KIND = {
  funerario: 'Funerario',
  vida: 'Vida',
  ap: 'Accidentes personales',
  salud: 'Salud',
  combinado: 'Combinado Familiar',
};
const RAMO_KIND = { vida: 1, ap: 5, funerario: 9, salud: 7, combinado: 51 };

function lista(raw, fallback) {
  return String(raw ?? fallback)
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^\d+$/.test(s));
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {Array<{ cproducto?: string, cramo?: number, xproducto?: string }>} planes planes de catálogos por ramo
 * @returns {Array<{ cproducto: string, nombre: string, cramo: number }>}
 */
function listarProductosScoring(env = process.env, planes = []) {
  const out = new Map();
  const add = (cproducto, nombre, cramo, ramoPlan) => {
    const k = String(cproducto).trim();
    if (!/^[0-9]+$/.test(k) || out.has(k)) return;
    const rp = Number(ramoPlan);
    out.set(k, {
      cproducto: k,
      nombre: nombre || `Producto ${k}`,
      cramo: Number(cramo),
      ramoPlan: Number.isFinite(rp) && rp > 0 ? rp : Number(cramo),
    });
  };
  const fuentes = [
    ['funerario', env.LAMUNDIAL_PRODUCTOS_FUNERARIO, env.LAMUNDIAL_PRODUCTO_FUNERARIO || '57'],
    ['vida', env.LAMUNDIAL_PRODUCTOS_VIDA, '76'],
    ['ap', env.LAMUNDIAL_PRODUCTOS_AP, '78,79'],
    ['salud', env.LAMUNDIAL_PRODUCTOS_SALUD, '14,15'],
    ['combinado', env.LAMUNDIAL_PRODUCTOS_COMBINADO, '51'],
  ];
  for (const [kind, raw, fb] of fuentes) {
    for (const c of lista(raw, fb)) add(c, NOMBRES_KIND[kind], RAMO_KIND[kind], RAMO_KIND[kind]);
  }
  for (const p of Array.isArray(planes) ? planes : []) {
    if (p?.cproducto) add(p.cproducto, String(p.xproducto || '').trim(), p.cproducto, p.cramo);
  }
  return [...out.values()].sort((a, b) => Number(a.cproducto) - Number(b.cproducto));
}

const RAMOS_CATALOGO = [1, 5, 7, 51];

/**
 * Arma la respuesta del endpoint: junta las listas fijas con los planes de cada ramo.
 * Si un ramo falla no se cae la lista; se devuelve `aviso` para que el front lo muestre.
 * @param {Record<string, unknown>} meta
 * @param {(m: object) => Promise<{ planes?: object[] }>} fetchPlanes
 * @param {NodeJS.ProcessEnv} env
 */
async function construirProductosScoring(meta, fetchPlanes, env = process.env) {
  const resultados = await Promise.allSettled(RAMOS_CATALOGO.map((r) => fetchPlanes({ ...meta, cramo: r })));
  let fallidos = 0;
  const planes = resultados.flatMap((r, i) => {
    if (r.status !== 'fulfilled') {
      fallidos += 1;
      console.error('[personas/productos-scoring] ramo', RAMOS_CATALOGO[i], r.reason?.message || r.reason);
      return [];
    }
    return (r.value.planes || []).filter((p) => Number(p.cramo) === RAMOS_CATALOGO[i]);
  });
  const out = { success: true, productos: listarProductosScoring(env, planes) };
  if (fallidos > 0) {
    out.aviso = fallidos === RAMOS_CATALOGO.length
      ? 'No se pudo leer el catálogo de planes; solo se muestran los productos configurados.'
      : 'Algunos ramos del catálogo no respondieron; la lista puede estar incompleta.';
  }
  return out;
}

module.exports = { listarProductosScoring, construirProductosScoring };
