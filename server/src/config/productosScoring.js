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
  const add = (cproducto, nombre, cramo) => {
    const k = String(cproducto).trim();
    if (!/^\d+$/.test(k) || out.has(k)) return;
    out.set(k, { cproducto: k, nombre: nombre || `Producto ${k}`, cramo: Number(cramo) });
  };
  const fuentes = [
    ['funerario', env.LAMUNDIAL_PRODUCTOS_FUNERARIO, env.LAMUNDIAL_PRODUCTO_FUNERARIO || '57'],
    ['vida', env.LAMUNDIAL_PRODUCTOS_VIDA, '76'],
    ['ap', env.LAMUNDIAL_PRODUCTOS_AP, '78,79'],
    ['salud', env.LAMUNDIAL_PRODUCTOS_SALUD, '14,15'],
    ['combinado', env.LAMUNDIAL_PRODUCTOS_COMBINADO, '51'],
  ];
  for (const [kind, raw, fb] of fuentes) {
    for (const c of lista(raw, fb)) add(c, `${NOMBRES_KIND[kind]} (${c})`, RAMO_KIND[kind]);
  }
  for (const p of Array.isArray(planes) ? planes : []) {
    if (p?.cproducto) add(p.cproducto, String(p.xproducto || '').trim(), p.cproducto);
  }
  return [...out.values()].sort((a, b) => Number(a.cproducto) - Number(b.cproducto));
}

module.exports = { listarProductosScoring };
