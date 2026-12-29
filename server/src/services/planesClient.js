/**
 * Cliente de planes RCV — POST /api/v1/valrep/planes/v2
 *
 * Destino: nest-api (NEST_API_URL, :3002 en srv001).
 *
 * Mapeo metadata SSO → payload:
 *   cproductor → cproductor + citem (productor emisor)
 *   cusuario   → cusuario
 *   cramo      → cramo (default 18)
 *   ctipo      → query ?ctipo= o metadata.ctipo
 *   centidad   → "P" (productor)
 */
const axios = require('axios');
const { buildAuthHeaders } = require('./nestTokenService');

const DEFAULT_PRODUCTOR = process.env.LAMUNDIAL_PRODUCTOR || '80080';
const DEFAULT_CUSUARIO = process.env.LAMUNDIAL_CUSUARIO || '4';
/** fn_validateCoberAccess (Sis2000) — usuario 4/7 no lista CA/PT/PP en spBuscaPlan. */
const DEFAULT_CUSUARIO_COBERTURAS =
  process.env.LAMUNDIAL_CUSUARIO_PLANES
  || process.env.LAMUNDIAL_CUSUARIO_COBERTURAS
  || '6';
const DEFAULT_RAMO = parseInt(process.env.LAMUNDIAL_RAMO || '18', 10);
/** Planes BINAC* en maplanes — ramo externo configurable (default 26). */
const RAMO_BINACIONAL = parseInt(process.env.LAMUNDIAL_RAMO_BINACIONAL || '28', 10);
const TIMEOUT = parseInt(process.env.LAMUNDIAL_TIMEOUT_MS, 10) || 30_000;
/** Máximo de caracteres del JSON crudo de La Mundial en logs (0 = sin truncar). */
const LOG_BODY_MAX = parseInt(process.env.LAMUNDIAL_LOG_PLANES_MAX || '4000', 10);

/**
 * Serializa un objeto para log, con truncado opcional.
 * @param {unknown} value
 * @returns {string}
 */
function stringifyForLog(value) {
  if (value == null) return String(value);
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (!LOG_BODY_MAX || text.length <= LOG_BODY_MAX) return text;
  return `${text.slice(0, LOG_BODY_MAX)}…[+${text.length - LOG_BODY_MAX} chars]`;
}

/**
 * Resumen legible de planes normalizados para grep en pm2 logs.
 * @param {Array<{ cplan: string, xplan?: string }>} planes
 * @returns {string}
 */
function summarizePlanes(planes) {
  if (!planes?.length) return '(vacío)';
  return planes
    .map((p) => `${p.cplan}${p.xplan ? `:${p.xplan.slice(0, 40)}` : ''}`)
    .join(', ');
}

/**
 * @param {'valrep/planes/v2'|'nest-api/valrep/planes/v2'} source
 * @param {string} target URL o nombre SP
 * @param {object} payload
 */
function logPlanesRequest(source, target, payload) {
  const ts = new Date().toISOString();
  console.log(`[Planes][${ts}] -> ${source} ${target} payload=${stringifyForLog(payload)}`);
}

/**
 * @param {'valrep/planes/v2'|'nest-api/valrep/planes/v2'} source
 * @param {number} httpOrRowsStatus HTTP status o 200 para SQL
 * @param {number} elapsedMs
 * @param {Array<{ cplan: string, xplan?: string }>} planes
 * @param {unknown} [rawBody] respuesta cruda La Mundial o recordset
 */
function logPlanesResponse(source, httpOrRowsStatus, elapsedMs, planes, rawBody) {
  const ts = new Date().toISOString();
  const count = planes?.length ?? 0;
  console.log(
    `[Planes][${ts}] <- ${source} status=${httpOrRowsStatus} ok in ${elapsedMs}ms count=${count} planes=[${summarizePlanes(planes)}]`,
  );
  if (rawBody != null) {
    console.log(`[Planes][${ts}] <- ${source} raw=${stringifyForLog(rawBody)}`);
  }
}

/**
 * @param {'valrep/planes/v2'|'nest-api/valrep/planes/v2'} source
 * @param {number} httpStatus
 * @param {number} elapsedMs
 * @param {unknown} data
 */
function logPlanesError(source, httpStatus, elapsedMs, data) {
  const ts = new Date().toISOString();
  console.warn(
    `[Planes][${ts}] <- ${source} status=${httpStatus} FAIL in ${elapsedMs}ms body=${stringifyForLog(data)}`,
  );
}

/**
 * Entero de productor Sis2000 (≥1). Si metadata trae vacío, 0 o no numérico → LAMUNDIAL_PRODUCTOR.
 * @param {unknown} raw
 * @returns {{ cproductor: number, source: 'metadata'|'default'|'default-fallback' }}
 */
function resolveCproductor(raw) {
  const fallback = parseInt(String(DEFAULT_PRODUCTOR), 10) || 80080;
  if (raw === undefined || raw === null) {
    return { cproductor: fallback, source: 'default' };
  }

  const text = String(raw).trim();
  if (!text) {
    return { cproductor: fallback, source: 'default' };
  }

  const n = parseInt(text.replace(/\D/g, ''), 10);
  if (!Number.isFinite(n) || n < 1) {
    console.warn(
      `[Planes] cproductor inválido en metadata (${JSON.stringify(raw)}); usando ${fallback}`,
    );
    return { cproductor: fallback, source: 'default-fallback' };
  }

  return { cproductor: n, source: 'metadata' };
}

/**
 * Usuario Sis2000 — prioridad SSO / env / default.
 * 1. metadata.cusuario_planes (override explícito)
 * 2. metadata.cusuario (sso-delegate / JWT Nexus)
 * 3. variables de entorno
 * 4. fallback numérico
 * @param {Record<string, unknown>} [nexusMetadata]
 * @param {string|number} [fallbackDefault]
 * @returns {number}
 */
function resolveCusuarioFromMetadata(nexusMetadata = {}, fallbackDefault = DEFAULT_CUSUARIO_COBERTURAS) {
  const raw =
    nexusMetadata.cusuario_planes
    ?? nexusMetadata.cusuario
    ?? process.env.LAMUNDIAL_CUSUARIO_PLANES
    ?? process.env.LAMUNDIAL_CUSUARIO_COBERTURAS
    ?? process.env.LAMUNDIAL_CUSUARIO
    ?? fallbackDefault;
  const n = parseInt(String(raw), 10);
  const fb = parseInt(String(fallbackDefault), 10);
  return Number.isFinite(n) && n > 0 ? n : (Number.isFinite(fb) && fb > 0 ? fb : 6);
}

/** cusuario con permiso fn_validateCoberAccess para listar/aplicar CA/PT/PP. */
function resolveCusuarioCoberturas(nexusMetadata = {}) {
  return resolveCusuarioFromMetadata(nexusMetadata, DEFAULT_CUSUARIO_COBERTURAS);
}

/**
 * Resuelve parámetros de canal/productor desde metadata del token Nexus.
 * @param {Record<string, unknown>} [nexusMetadata]
 * @returns {{ cproductor: number, cusuario: string|number, cramo: number, ctipo?: number, cproductorSource: string }}
 */
function resolvePlanesParams(nexusMetadata = {}) {
  const rawProductor =
    nexusMetadata.cproductor ??
    nexusMetadata.productor ??
    nexusMetadata.citem;

  const { cproductor, source: cproductorSource } = resolveCproductor(rawProductor);

  const cusuario = resolveCusuarioFromMetadata(nexusMetadata, DEFAULT_CUSUARIO);

  const cramo = parseInt(
    nexusMetadata.cramo != null ? String(nexusMetadata.cramo) : String(DEFAULT_RAMO),
    10,
  );

  let ctipo;
  if (nexusMetadata.ctipo != null && nexusMetadata.ctipo !== '') {
    ctipo = parseInt(String(nexusMetadata.ctipo), 10);
  }

  return { cproductor, cusuario, cramo, ctipo, cproductorSource };
}

/**
 * Sub-canal alterno (cscanalalt) desde metadata SSO / query bridge.
 * @param {Record<string, unknown>} meta
 * @returns {number|null}
 */
function parseCscanalalt(meta = {}) {
  const raw = meta.cscanalalt_in ?? meta.cscanalalt ?? meta.csub ?? null;
  if (raw == null || raw === '') return null;
  const n = parseInt(String(raw), 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Arma csubitem compuesto estilo Sis2000 (ej. productor 348 + gestor 342 → "348-342").
 * Paridad remisión/emisión legacy SysIP.
 * @param {Record<string, unknown>} meta
 * @returns {string|null}
 */
function preferGestorCode(a, b) {
  const sa = a != null ? String(a).trim() : '';
  const sb = b != null ? String(b).trim() : '';
  if (!sa) return sb || null;
  if (!sb) return sa || null;
  if (sb.startsWith(`${sa}-`)) return sb;
  if (sa.startsWith(`${sb}-`)) return sa;
  if (sa.includes('-') && !sb.includes('-')) return sa;
  if (sb.includes('-') && !sa.includes('-')) return sb;
  return sa;
}

function isLikelyGestorCode(code, parent) {
  if (!code || String(code).includes('@')) return false;
  const value = String(code).trim();
  if (value.includes('-')) return true;
  if (!/^\d+$/.test(value) || value.length < 3) return false;
  return !parent || value !== String(parent).trim();
}

function composeGestorCsubitem(meta = {}) {
  const parentRaw =
    meta.citem
    ?? meta.cproductor
    ?? meta.ccanalalt_in
    ?? meta.ccanalalt;
  const parent = parentRaw != null ? String(parentRaw).trim() : '';

  const gestorStr = preferGestorCode(meta.cgestor, meta.cgestor_in) || '';
  if (gestorStr.includes('-') && !gestorStr.includes('@')) {
    return gestorStr;
  }

  const explicit = meta.csubitem != null ? String(meta.csubitem).trim() : '';
  if (explicit.includes('-') && !explicit.includes('@')) {
    return explicit;
  }

  if (gestorStr && !gestorStr.includes('@') && isLikelyGestorCode(gestorStr, parent)) {
    if (parent && parent !== gestorStr) {
      return `${parent}-${gestorStr}`;
    }
    return gestorStr;
  }

  if (explicit && isLikelyGestorCode(explicit, parent)) {
    if (parent && parent !== explicit && !explicit.includes('-')) {
      return `${parent}-${explicit}`;
    }
    return explicit;
  }

  return null;
}

/**
 * Código gestor para exclusión mausuplan (itipouso=E).
 * Solo se envía cuando hay contexto de actor marketplace; sin match → null (sin filtro).
 * En centidad C va el canal: mausuplan.citem es ccanalalt y no distingue subcanal (el subcanal 55 de
 * un canal no es el canal 55). Las exclusiones por subcanal no existen en la tabla.
 * @param {Record<string, unknown>} meta
 * @returns {string|null}
 */
function resolveCsubitemForExclusion(meta = {}) {
  const composed = composeGestorCsubitem(meta);
  if (composed) return composed;

  const centidad = meta.centidad != null
    ? String(meta.centidad).trim().toUpperCase()
    : '';
  if (!centidad || centidad === 'G') return null;

  if (centidad === 'C') {
    const raw = meta.citem ?? meta.ccanalalt_in ?? meta.ccanalalt;
    if (raw != null && String(raw).trim() !== '') {
      return String(raw).trim();
    }
  }

  return null;
}

/**
 * Arma el body para valrep/planes/v2 según contrato La Mundial QA.
 * @param {Record<string, unknown>} nexusMetadata
 * @param {number|null|undefined} ctipoQuery — ?ctipo= del GET /catalogo/planes
 * @param {'N'|'E'|'B'|null|undefined} iplacaQuery — ?iplaca= (B = binacional → bnacional en SP)
 */
function buildPlanesV2Body(nexusMetadata = {}, ctipoQuery, iplacaQuery) {
  const { cproductor, cusuario, cramo: metaCramo, ctipo: metaCtipo } = resolvePlanesParams(nexusMetadata);
  const ctipo = ctipoQuery != null && !Number.isNaN(ctipoQuery)
    ? ctipoQuery
    : metaCtipo;

  const iplaca = iplacaQuery
    || (nexusMetadata.iplaca != null ? String(nexusMetadata.iplaca).trim().toUpperCase() : '');

  // BINAC/BINACA/BINACB: usar ramo 28 en maplanes (iplaca B); evitar fila duplicada cramo 18.
  const cramo = iplaca === 'B' ? RAMO_BINACIONAL : metaCramo;

  const centidad = nexusMetadata.centidad != null
    ? String(nexusMetadata.centidad).trim().toUpperCase()
    : 'P';
  const citem = nexusMetadata.citem != null && nexusMetadata.citem !== ''
    ? String(nexusMetadata.citem).trim()
    : String(cproductor);

  const body = {
    centidad,
    citem,
    cproductor,
    cusuario: String(resolveCusuarioCoberturas(nexusMetadata)),
    cramo,
  };

  if (ctipo != null && !Number.isNaN(ctipo)) {
    body.ctipo = ctipo;
  }

  if (iplaca === 'B' || iplaca === 'E' || iplaca === 'N') {
    body.iplaca = iplaca;
  }

  const csubitem = resolveCsubitemForExclusion(nexusMetadata);
  if (csubitem) {
    body.csubitem = csubitem;
  }

  const cproducto = nexusMetadata.cproducto != null
    ? String(nexusMetadata.cproducto).trim()
    : '';
  if (cproducto) {
    body.cproducto = cproducto;
  }

  return body;
}

/**
 * Parsea un ítem JSON de cobertura opcional (CA/PT/PP/AP).
 * @param {unknown} raw
 * @returns {{ value: string, text: string }|null}
 */
function parseJsonCoberturaItem(raw) {
  if (!raw) return null;
  if (typeof raw === 'object' && raw.id != null) {
    return {
      value: String(raw.id).trim(),
      text: String(raw.value ?? raw.text ?? raw.id).trim(),
    };
  }
  if (typeof raw === 'string') {
    const s = raw.trim();
    if (!s || s.toLowerCase() === 'cober') return null;
    try {
      const item = JSON.parse(s);
      if (item?.id != null) {
        return {
          value: String(item.id).trim(),
          text: String(item.value ?? item.text ?? item.id).trim(),
        };
      }
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Parsea xcober de valrep/planes/v2 → chips "Incluir" (paridad SysIP receipt-vehicle-form).
 * El SP devuelve xcobertura1..4 y/o varias columnas alias xcober/cober con JSON.
 * @param {Record<string, unknown>} p
 * @returns {{ value: string, text: string }[]|undefined}
 */
function parsePlanCoberturasAdicionales(p) {
  const sources = [];
  const rawXcober = p.xcober ?? p.XCOBER;
  if (Array.isArray(rawXcober)) sources.push(...rawXcober);
  else if (rawXcober) sources.push(rawXcober);

  for (let i = 1; i <= 4; i += 1) {
    if (p[`xcobertura${i}`]) sources.push(p[`xcobertura${i}`]);
    if (p[`XCOBERTURA${i}`]) sources.push(p[`XCOBERTURA${i}`]);
  }

  const rawCober = p.cober ?? p.COBER;
  if (Array.isArray(rawCober)) sources.push(...rawCober);
  else if (rawCober) sources.push(rawCober);

  const seen = new Set();
  const items = [];
  for (const raw of sources) {
    const item = parseJsonCoberturaItem(raw);
    if (item && !seen.has(item.value)) {
      seen.add(item.value);
      items.push(item);
    }
  }

  return items.length > 0 ? items : undefined;
}

/**
 * Normaliza una fila de plan al formato consumido por el frontend.
 * @param {Record<string, unknown>} p
 * @param {number} defaultRamo
 */
function normalizePlanRow(p, defaultRamo) {
  return {
    cplan: String(p.cplan ?? p.CPLAN ?? '').trim(),
    xplan: String(p.xplan ?? p.XPLAN ?? '').trim(),
    xplan_c: String(p.xplan_c ?? p.XPLAN_C ?? p.xplan ?? p.XPLAN ?? '').trim(),
    cramo: Number(p.cramo ?? p.CRAMO ?? defaultRamo),
    cmoneda: String(p.cmoneda ?? p.CMONEDA ?? 'USD').trim(),
    cproducto: String(p.cproducto ?? p.CPRODUCTO ?? '').trim() || undefined,
    xproducto: String(p.xproducto ?? p.XPRODUCTO ?? '').trim() || undefined,
    coberturasAdicionales: parsePlanCoberturasAdicionales(p),
    // R-100229: el RCV del plan se reparte entre todas las cuotas para el productor consultado.
    brcvFraccionado: p.brcv_fraccionado === true || Number(p.brcv_fraccionado) === 1,
  };
}

/**
 * Base URL del servicio de planes (nest-api por defecto).
 * @returns {string}
 */
function getValrepBaseUrl() {
  if (process.env.PLANES_API_URL?.trim()) {
    return process.env.PLANES_API_URL.trim().replace(/\/$/, '');
  }
  return (
    process.env.NEST_API_URL ||
    process.env.SYSIP_API_URL ||
    'http://127.0.0.1:3002'
  ).replace(/\/$/, '');
}

/**
 * Bearer JWT legacy (ya no se usa — planes vía nest-api interno).
 * @deprecated
 */
function getValrepBearerToken() {
  const raw = (
    process.env.LAMUNDIAL_VALREP_BEARER_TOKEN ||
    process.env.LAMUNDIAL_BEARER_TOKEN ||
    ''
  ).trim();
  if (!raw) return '';
  return raw.startsWith('Bearer ') ? raw.slice(7).trim() : raw;
}

/**
 * @param {string} baseUrl
 * @returns {boolean}
 */
function isInternalPlanesApi(baseUrl) {
  try {
    const { hostname, port } = new URL(baseUrl);
    if (hostname === 'localhost' || hostname === '127.0.0.1') return true;
    if (port === '3002') return true;
  } catch {
    /* ignore */
  }
  return (process.env.PLANES_API_INTERNAL || 'true').toLowerCase() !== 'false';
}

/**
 * Headers HTTP según destino (nest-api interno con Bearer; externo La Mundial legacy).
 * @param {string} baseUrl
 * @returns {Promise<Record<string, string>>}
 */
async function getValrepAuthHeaders(baseUrl) {
  if (isInternalPlanesApi(baseUrl)) {
    return buildAuthHeaders({
      Accept: 'application/json',
    });
  }
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
}

/**
 * Consulta planes vía API La Mundial valrep/planes/v2.
 * @param {Record<string, unknown>} nexusMetadata
 * @param {number|null|undefined} ctipoQuery
 * @param {'N'|'E'|'B'|null|undefined} iplacaQuery
 */
async function fetchPlanesV2(nexusMetadata = {}, ctipoQuery, iplacaQuery) {
  const body = buildPlanesV2Body(nexusMetadata, ctipoQuery, iplacaQuery);
  const baseUrl = getValrepBaseUrl();
  const url = `${baseUrl}/api/v1/valrep/planes/v2`;
  const source = isInternalPlanesApi(baseUrl)
    ? 'nest-api/valrep/planes/v2'
    : 'valrep/planes/v2';
  const headers = await getValrepAuthHeaders(baseUrl);

  logPlanesRequest(source, url, body);

  const t0 = Date.now();
  let data;
  let status;
  try {
    ({ data, status } = await axios.post(url, body, {
      headers,
      timeout: TIMEOUT,
      validateStatus: () => true,
    }));
  } catch (netErr) {
    const elapsed = Date.now() - t0;
    logPlanesError(source, 0, elapsed, { message: netErr.message });
    throw netErr;
  }
  const elapsed = Date.now() - t0;

  if (status >= 400 || data?.status === false) {
    logPlanesError(source, status, elapsed, data);
    const msg = data?.message || data?.mensaje || `HTTP ${status}`;
    const err = new Error(msg);
    err.code = 'PLANES_V2_HTTP';
    err.status = status;
    throw err;
  }

  const raw =
    data?.data?.plan ??
    data?.data?.planes ??
    data?.plan ??
    data?.info ??
    [];

  const list = Array.isArray(raw) ? raw : [];
  const planes = list
    .map((p) => normalizePlanRow(p, body.cramo))
    .filter((p) => p.cplan);

  const mensajeRaw =
    data?.data?.mensaje
    ?? data?.data?.message
    ?? data?.mensaje
    ?? data?.message
    ?? '';
  const mensaje = typeof mensajeRaw === 'string' && mensajeRaw.trim()
    ? mensajeRaw.trim()
    : undefined;

  logPlanesResponse(source, status, elapsed, planes, data);

  return { planes, mensaje, source, request: body };
}

module.exports = {
  resolveCproductor,
  resolveCusuarioFromMetadata,
  resolveCusuarioCoberturas,
  resolvePlanesParams,
  resolveCsubitemForExclusion,
  composeGestorCsubitem,
  parseCscanalalt,
  buildPlanesV2Body,
  normalizePlanRow,
  fetchPlanesV2,
  getValrepBaseUrl,
  getValrepAuthHeaders,
};
