/**
 * Lista de productos para el selector del panel de scoring (solo lectura, sin backend nuevo en Sis2000).
 * Fuentes: catálogo del MarketPlace (maproductos vía nest-api, principal), planes del catálogo por ramo
 * (fetchPlanesV2) y listas LAMUNDIAL_PRODUCTOS_* (+ ramo de RAMO_BY_KIND) como respaldo.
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

const RAMOS_PERSONAS = new Set([1, 5, 7, 9, 45, 51]);
const RAMOS_RCV = new Set([18, 28]);
const CPRODUCTO_RCV = '24';

const strField = (row, ...keys) => {
  for (const k of keys) {
    const v = row?.[k];
    if (v == null) continue;
    const t = String(v).trim();
    if (t) return t;
  }
  return '';
};
const norm = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();

/**
 * Tipo de flujo de emisión y si ese flujo muestra el cuestionario de salud.
 * Todos los flujos del módulo (personas, RCV, cotización RCV, patrimoniales, proveedor) piden el
 * cuestionario si el producto está configurado en el panel; si no, siguen como siempre.
 * Misma regla que Nexus (portal-sis-product.mapper inferFlow) más los ramos de personas.
 * @returns {{ tipo: 'personas'|'rcv'|'patrimonial', cuestionario: boolean }}
 */
function clasificarProducto({ cproducto, cramo, ramoPlan, xform, enLista }) {
  const ramos = [Number(cramo), Number(ramoPlan)].filter((n) => Number.isFinite(n) && n > 0);
  const xf = String(xform || '').toLowerCase();
  if (enLista || ramos.some((r) => RAMOS_PERSONAS.has(r))) return { tipo: 'personas', cuestionario: true };
  if (xf.includes('rcv') || xf === 'automobile' || cproducto === CPRODUCTO_RCV || ramos.some((r) => RAMOS_RCV.has(r))) {
    return { tipo: 'rcv', cuestionario: true };
  }
  return { tipo: 'patrimonial', cuestionario: true };
}

/**
 * Une las fuentes por código (sin duplicados). Prioridad del nombre: catálogo del MarketPlace,
 * luego producto del plan, luego el nombre genérico de la lista env.
 * @param {NodeJS.ProcessEnv} env
 * @param {Array<{ cproducto?: string, cramo?: number, xproducto?: string, xplan?: string }>} planes planes de catálogos por ramo
 * @param {Array<Record<string, unknown>>} catalogo filas de maproductos (MarketPlace)
 * @returns {Array<{ cproducto: string, nombre: string, detalle: string, cramo: number, ramoPlan: number, tipo: string, cuestionario: boolean }>}
 */
function listarProductosScoring(env = process.env, planes = [], catalogo = []) {
  const acc = new Map();
  const get = (cod) => {
    if (!acc.has(cod)) acc.set(cod, { cproducto: cod, nombreCat: '', nombrePlan: '', nombreEnv: '', detalle: '', planNombre: '', cramoEnv: 0, ramoCat: 0, ramoPlan: 0, xform: '', enLista: false });
    return acc.get(cod);
  };
  const valido = (c) => /^[0-9]+$/.test(c);

  for (const row of Array.isArray(catalogo) ? catalogo : []) {
    const cod = strField(row, 'cproducto', 'CPRODUCTO');
    if (!valido(cod)) continue;
    const r = get(cod);
    r.nombreCat = r.nombreCat || strField(row, 'xdescripcion_l', 'xproducto', 'XPRODUCTO');
    const d = strField(row, 'xdescripcion_prod');
    if (d && !/\.(png|jpe?g|svg|webp)$/i.test(d)) r.detalle = r.detalle || d;
    r.ramoCat = r.ramoCat || Number(strField(row, 'cramo', 'CRAMO')) || 0;
    r.xform = r.xform || strField(row, 'xform', 'XFORM');
  }
  for (const p of Array.isArray(planes) ? planes : []) {
    const cod = String(p?.cproducto ?? '').trim();
    if (!valido(cod)) continue;
    const r = get(cod);
    r.nombrePlan = r.nombrePlan || String(p.xproducto || '').trim();
    r.planNombre = r.planNombre || String(p.xplan || '').trim();
    r.ramoPlan = r.ramoPlan || Number(p.cramo) || 0;
  }
  const fuentes = [
    ['funerario', env.LAMUNDIAL_PRODUCTOS_FUNERARIO, env.LAMUNDIAL_PRODUCTO_FUNERARIO || '57'],
    ['vida', env.LAMUNDIAL_PRODUCTOS_VIDA, '76'],
    ['ap', env.LAMUNDIAL_PRODUCTOS_AP, '78,79'],
    ['salud', env.LAMUNDIAL_PRODUCTOS_SALUD, '14,15'],
    ['combinado', env.LAMUNDIAL_PRODUCTOS_COMBINADO, '51'],
  ];
  for (const [kind, raw, fb] of fuentes) {
    for (const c of lista(raw, fb)) {
      const r = get(c);
      r.nombreEnv = r.nombreEnv || NOMBRES_KIND[kind];
      r.cramoEnv = r.cramoEnv || RAMO_KIND[kind];
      r.ramoPlan = r.ramoPlan || RAMO_KIND[kind];
      r.enLista = true;
    }
  }

  const out = [...acc.values()].map((r) => {
    const cramo = r.cramoEnv || Number(r.cproducto);
    const ramoPlan = r.ramoCat || r.ramoPlan || cramo;
    const clase = clasificarProducto({ cproducto: r.cproducto, cramo: r.ramoCat, ramoPlan: r.ramoPlan || r.ramoCat, xform: r.xform, enLista: r.enLista });
    return {
      cproducto: r.cproducto,
      nombre: r.nombreCat || r.nombrePlan || r.nombreEnv || `Producto ${r.cproducto}`,
      detalle: '',
      _det: r.detalle || r.planNombre,
      cramo,
      ramoPlan,
      tipo: clase.tipo,
      cuestionario: clase.cuestionario,
    };
  });

  // Mismo nombre en dos códigos: se agrega el detalle del catálogo (o el plan) si distingue.
  const porNombre = new Map();
  for (const o of out) {
    const k = norm(o.nombre);
    porNombre.set(k, [...(porNombre.get(k) || []), o]);
  }
  for (const grupo of porNombre.values()) {
    if (grupo.length < 2) continue;
    for (const o of grupo) if (o._det && norm(o._det) !== norm(o.nombre)) o.detalle = o._det;
  }
  for (const o of out) delete o._det;
  return out.sort((a, b) => Number(a.cproducto) - Number(b.cproducto));
}

const RAMOS_CATALOGO = [1, 5, 7, 51];

/**
 * Arma la respuesta del endpoint: junta las listas fijas con los planes de cada ramo.
 * Si un ramo falla no se cae la lista; se devuelve `aviso` para que el front lo muestre.
 * @param {Record<string, unknown>} meta
 * @param {(m: object) => Promise<{ planes?: object[] }>} fetchPlanes
 * @param {NodeJS.ProcessEnv} env
 */
async function construirProductosScoring(meta, fetchPlanes, env = process.env, fetchCatalogo = null) {
  const [resultados, cat] = await Promise.all([
    Promise.allSettled(RAMOS_CATALOGO.map((r) => fetchPlanes({ ...meta, cramo: r }))),
    fetchCatalogo
      ? Promise.resolve().then(() => fetchCatalogo(meta)).then((rows) => ({ rows }), (err) => ({ err }))
      : Promise.resolve({ rows: [] }),
  ]);
  let fallidos = 0;
  const planes = resultados.flatMap((r, i) => {
    if (r.status !== 'fulfilled') {
      fallidos += 1;
      console.error('[personas/productos-scoring] ramo', RAMOS_CATALOGO[i], r.reason?.message || r.reason);
      return [];
    }
    return (r.value.planes || []).filter((p) => Number(p.cramo) === RAMOS_CATALOGO[i]);
  });
  const catalogoFallo = Boolean(cat.err);
  if (catalogoFallo) console.error('[personas/productos-scoring] catálogo MarketPlace', cat.err?.message || cat.err);
  const out = { success: true, productos: listarProductosScoring(env, planes, cat.rows || []) };
  if (catalogoFallo && fallidos === 0) {
    out.aviso = 'No se pudo leer el catálogo del MarketPlace; se muestran los productos de los planes y los configurados.';
  } else if (fallidos > 0) {
    out.aviso = fallidos === RAMOS_CATALOGO.length
      ? 'No se pudo leer el catálogo de planes; solo se muestran los productos configurados.'
      : 'Algunos ramos del catálogo no respondieron; la lista puede estar incompleta.';
  }
  return out;
}

module.exports = { listarProductosScoring, construirProductosScoring, clasificarProducto };
