/**
 * Cliente hacia nest-api / SysIP para Riesgos Generales (Patrimonial, cramo 20).
 * Maneja cotizaciones con /quote-generalRisks y emisiones con /generalRisks.
 */
const axios = require('axios');
const {
  getBaseUrl,
  buildAuthHeaders,
  trackResponse,
} = require('./nestTokenService');
const { resolveEntityContext } = require('./canalClient');

const DEFAULT_RAMO = parseInt(process.env.LAMUNDIAL_RAMO_PATRIMONIAL || '28', 10);
const DEFAULT_TIMEOUT = 30_000;

const PATH_PREFIX = '/api/v1/valrep/';

function getTimeout() {
  return parseInt(process.env.LAMUNDIAL_TIMEOUT_MS, 10) || DEFAULT_TIMEOUT;
}

let _patrimonial = null;
let _patrimonialCfg = null;

function getConfig() {
  return {
    baseUrl: getBaseUrl(),
    apiKey: process.env.PERSONAS_API_KEY || process.env.LAMUNDIAL_PERSON_APIKEY || '',
    timeout: parseInt(process.env.LAMUNDIAL_TIMEOUT_MS, 10) || DEFAULT_TIMEOUT,
    cramo: DEFAULT_RAMO,
  };
}

async function axiosOpts(extra = {}) {
  return {
    headers: await buildAuthHeaders(),
    timeout: getTimeout(),
    validateStatus: () => true,
    ...extra,
  };
}

function getPatrimonial() {
  const cfg = getConfig();
  if (_patrimonial && _patrimonialCfg &&
    _patrimonialCfg.baseUrl === cfg.baseUrl &&
    _patrimonialCfg.timeout === cfg.timeout) {
    return _patrimonial;
  }
  _patrimonial = axios.create({
    baseURL: `${cfg.baseUrl.replace(/\/$/, '')}${PATH_PREFIX}`,
    timeout: cfg.timeout,
    headers: { 'Content-Type': 'application/json' },
    validateStatus: () => true,
  });
  _patrimonialCfg = cfg;
  return _patrimonial;
}

async function post(endpoint, body, extraHeaders) {
  const client = getPatrimonial();
  const ts = new Date().toISOString();
  console.log(`[Patrimonial][${ts}] -> ${endpoint} ${JSON.stringify(body).slice(0, 1500)}`);
  const t0 = Date.now();
  let response;
  const authHeaders = await buildAuthHeaders(extraHeaders);
  try {
    response = trackResponse(await client.post(endpoint, body, { headers: authHeaders }));
  } catch (netErr) {
    const err = new Error(`Red no disponible llamando ${endpoint}: ${netErr.message}`);
    err.code = 'PATRIMONIAL_NETWORK';
    err.endpoint = endpoint;
    throw err;
  }
  const elapsed = Date.now() - t0;
  const ok = response.data?.status === true;
  console.log(`[Patrimonial][${ts}] <- ${endpoint} ${response.status} ${ok ? 'ok' : 'FAIL'} in ${elapsed}ms`);
  if (!ok) console.warn(`[Patrimonial] body: ${JSON.stringify(response.data).slice(0, 800)}`);
  return response;
}

function extractErrorMessage(data) {
  if (!data) return 'Sin respuesta del servidor';
  if (typeof data === 'string') {
    const s = data.trim();
    if (s.startsWith('<')) return 'El servidor retornó HTML (ruta no encontrada o proxy)';
    return s.slice(0, 300);
  }
  if (data.message) {
    return Array.isArray(data.message) ? data.message.join('; ') : String(data.message);
  }
  if (data.result?.error) return String(data.result.error);
  if (data.error) return typeof data.error === 'object' ? JSON.stringify(data.error) : String(data.error);
  try {
    const snippet = JSON.stringify(data).slice(0, 400);
    if (snippet && snippet !== '{}') return `Respuesta: ${snippet}`;
  } catch (_) { /* ignore */ }
  return 'Error desconocido en módulo patrimonial';
}

function buildError(httpStatus, data, endpoint) {
  const message = extractErrorMessage(data);
  let code = 'PATRIMONIAL_ERROR';
  const lower = message.toLowerCase();
  const bfCode = data?.code ?? data?.result?.code;
  if (require('./beneficiarioFinal').isBeneficiarioFinalCode(bfCode)) code = String(bfCode);
  else if (httpStatus === 401 || httpStatus === 403) code = 'PATRIMONIAL_UNAUTHORIZED';
  else if (lower.includes('poliza vigente') || lower.includes('póliza vigente')) code = 'PATRIMONIAL_DUPLICATE';
  else if (httpStatus >= 500) code = 'PATRIMONIAL_SERVER_ERROR';

  const err = new Error(message);
  err.code = code;
  err.httpStatus = httpStatus;
  err.endpoint = endpoint;
  err.raw = data;
  return err;
}

/**
 * Consulta la lista de planes vigentes para el canal SSO (cproducto/centidad/citem).
 * @param {number} [cramo] Ramo del SSO. Sin valor no se filtra por ramo.
 * @param {Record<string, unknown>} [canal]
 */
async function getPlanesPatrimonial(cramo, canal = {}) {
  return getPlanes(cramo, canal);
}

/**
 * sp_busca_plan_producto_nexus resuelve por cproducto + centidad + citem; el ramo
 * viaja en cada fila, así que el filtro por ramo se aplica sobre la respuesta.
 * @param {Array<object>} rows
 * @param {number|null} cramo
 * @returns {Array<object>}
 */
function filterPlanesByRamo(rows, cramo) {
  if (!Array.isArray(rows)) return [];
  if (cramo == null || !Number.isFinite(cramo)) return rows;

  const conRamo = rows.filter((row) => row?.cramo != null || row?.CRAMO != null);
  if (!conRamo.length) {
    console.warn(`[Patrimonial] planes sin cramo en la respuesta; no se filtra por ramo ${cramo}`);
    return rows;
  }

  const ramos = [...new Set(conRamo.map((row) => Number(row.cramo ?? row.CRAMO)))];
  // Paridad SysIP POST /valrep/planes/producto: el SP devuelve todos los ramos del producto/canal.
  if (ramos.length > 1) {
    return conRamo;
  }

  const delRamo = conRamo.filter((row) => Number(row.cramo ?? row.CRAMO) === cramo);
  if (!delRamo.length) {
    console.warn(
      `[Patrimonial] sin planes del ramo SSO ${cramo} (disponible: ${ramos.join(', ')}); se devuelven todos los del producto`,
    );
    return conRamo;
  }
  return delRamo;
}

async function getPlanes(cramoSso, canal = {}) {
  const cramo = cramoSso != null && String(cramoSso).trim() !== ''
    ? Number(cramoSso)
    : null;
  const entity = resolveEntityContext(canal);
  const cproducto = canal.cproducto != null && String(canal.cproducto).trim() !== ''
    ? String(canal.cproducto).trim()
    : '';
  if (!cproducto) {
    const err = new Error('SSO sin cproducto: no se pueden consultar los planes patrimoniales.');
    err.code = 'PATRIMONIAL_SSO_PRODUCTO';
    err.httpStatus = 400;
    throw err;
  }
  if (!entity) {
    const err = new Error('SSO sin centidad/citem: no se pueden consultar los planes patrimoniales.');
    err.code = 'PATRIMONIAL_SSO_CANAL';
    err.httpStatus = 400;
    throw err;
  }
  const endpoint = '/planes/producto';
  const response = await post(endpoint, {
    cproducto,
    centidad: entity.centidad,
    citem: entity.citem,
  });
  if (response.status >= 200 && response.status < 300 && response.data?.status === true) {
    const rows = response.data.data?.plan ?? [];
    const planes = filterPlanesByRamo(rows, cramo);
    return { planes, raw: response.data };
  }
  throw buildError(response.status, response.data, endpoint);
}

const BCV_RATE_BUDGET_MS = 8_000;
const BCV_RATE_MIN_ATTEMPT_MS = 1_000;
/** Días calendario hacia atrás a consultar en moneda/tasa-bcv (fines de semana/feriados). */
const BCV_MONEDA_LOOKBACK_DAYS = 5;
/** Antigüedad máxima (días) aceptada para la tasa de respaldo reaseguro/tasa-bcv. */
const BCV_REASEGURO_MAX_AGE_DAYS = 7;
const MS_PER_DAY = 86_400_000;

function todayCaracasYmd(now = new Date()) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Caracas' }).format(now);
  } catch (_) {
    return now.toISOString().slice(0, 10);
  }
}

function parsePositiveRate(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : 0;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^\d+(?:\.\d+)?$/.test(trimmed)) return 0;
    const n = Number(trimmed);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }
  return 0;
}

/** Convierte 'YYYY-MM-DD' (o ISO con hora) a epoch UTC de medianoche; NaN si no es fecha válida. */
function ymdToUtcMs(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(String(value ?? '').trim());
  if (!m) return NaN;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const ms = Date.UTC(y, mo - 1, d);
  const check = new Date(ms);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return NaN;
  return ms;
}

/** Desplaza una fecha 'YYYY-MM-DD' en días calendario con aritmética UTC (sin efectos de DST). */
function shiftYmd(ymd, deltaDays) {
  const ms = ymdToUtcMs(ymd);
  if (Number.isNaN(ms)) return ymd;
  return new Date(ms + (deltaDays * MS_PER_DAY)).toISOString().slice(0, 10);
}

/** Días calendario entre dos fechas 'YYYY-MM-DD' (newer - older); NaN si alguna es inválida. */
function daysBetweenYmd(olderYmd, newerYmd) {
  const older = ymdToUtcMs(olderYmd);
  const newer = ymdToUtcMs(newerYmd);
  if (Number.isNaN(older) || Number.isNaN(newer)) return NaN;
  return Math.round((newer - older) / MS_PER_DAY);
}

function awaitWithinBudget(promise, timeoutMs) {
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`Tiempo de espera excedido (${timeoutMs}ms)`);
      err.code = 'BCV_AUTH_TIMEOUT';
      reject(err);
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    clearTimeout(timer);
  });
}

function deriveRateFromAmounts(mprima, mprimaext) {
  const bs = Number(mprima);
  const ext = Number(mprimaext);
  if (!Number.isFinite(bs) || !Number.isFinite(ext) || bs <= 0 || ext <= 0) {
    return 0;
  }
  return Number((bs / ext).toFixed(4));
}

/**
 * Obtiene la tasa BCV USD vigente vía nest-api.
 * Intenta primero la tasa del día (/api/v1/moneda/tasa-bcv); si no hay publicación
 * para la fecha (404 o 200 sin tasa: feriado/fin de semana/desfase post-20:00 VET)
 * retrocede hasta BCV_MONEDA_LOOKBACK_DAYS días en el mismo endpoint. Si moneda falla
 * (red/timeout, 5xx, 401/403) corta el lookback y usa el respaldo
 * (/api/v1/reaseguro/tasa-bcv), descartando tasas con fechaTasa de más de
 * BCV_REASEGURO_MAX_AGE_DAYS días. Todo dentro de un presupuesto de tiempo acotado.
 * @param {string} [base]
 * @returns {Promise<number>} tasa > 0 o 0 si no estuvo disponible
 */
async function fetchCurrentBcvUsdRate(base = getBaseUrl()) {
  const fecha = todayCaracasYmd();
  const totalBudget = Math.min(getTimeout(), BCV_RATE_BUDGET_MS);
  const deadline = Date.now() + totalBudget;

  let baseOpts;
  try {
    const authBudget = Math.max(
      Math.min(totalBudget, BCV_RATE_MIN_ATTEMPT_MS),
      Math.floor(totalBudget / 2),
    );
    baseOpts = await awaitWithinBudget(
      axiosOpts({ timeout: totalBudget }),
      authBudget,
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[Patrimonial] Error preparando consulta de tasa BCV: ${msg}`);
    return 0;
  }

  // hoy + lookback en moneda + respaldo reaseguro
  const plannedAttempts = BCV_MONEDA_LOOKBACK_DAYS + 2;
  let attemptsDone = 0;
  const attemptTimeoutFor = (remaining) => {
    const attemptsLeft = Math.max(1, plannedAttempts - attemptsDone);
    return Math.max(
      Math.min(remaining, Math.floor(remaining / attemptsLeft)),
      Math.min(remaining, BCV_RATE_MIN_ATTEMPT_MS),
    );
  };
  const readRate = (response) => {
    const body = response.data?.data ?? response.data;
    return { body, rate: parsePositiveRate(body?.ptasa ?? body?.tasa ?? body?.ptasamon) };
  };

  // 1. moneda/tasa-bcv: hoy y, si no hay publicación, días calendario previos.
  for (let back = 0; back <= BCV_MONEDA_LOOKBACK_DAYS; back += 1) {
    const remaining = deadline - Date.now();
    // El lookback reserva un intento mínimo para el respaldo reaseguro.
    if (remaining <= 0 || (back > 0 && remaining <= BCV_RATE_MIN_ATTEMPT_MS)) break;
    const day = back === 0 ? fecha : shiftYmd(fecha, -back);
    const url = `${base}/api/v1/moneda/tasa-bcv?fecha=${encodeURIComponent(day)}`;
    const attemptTimeout = attemptTimeoutFor(remaining);
    attemptsDone += 1;
    let response;
    try {
      response = trackResponse(
        await axios.get(url, { ...baseOpts, timeout: attemptTimeout }),
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[Patrimonial] Error consultando tasa BCV en ${url}: ${msg}`);
      break;
    }
    if (response.status >= 200 && response.status < 300) {
      const { rate } = readRate(response);
      if (rate > 0) return rate;
      continue;
    }
    if (response.status === 404) continue;
    // 5xx, 401/403 u otro error: no insistir con moneda, pasar al respaldo.
    console.warn(`[Patrimonial] moneda/tasa-bcv respondió HTTP ${response.status}; se usa respaldo reaseguro.`);
    break;
  }

  // 2. Respaldo: reaseguro/tasa-bcv (última tasa vigente), con cota de antigüedad.
  const remaining = deadline - Date.now();
  if (remaining <= 0) return 0;
  const url = `${base}/api/v1/reaseguro/tasa-bcv?fecha=${encodeURIComponent(fecha)}&moneda=USD`;
  try {
    const response = trackResponse(
      await axios.get(url, { ...baseOpts, timeout: attemptTimeoutFor(remaining) }),
    );
    if (response.status >= 200 && response.status < 300) {
      const { body, rate } = readRate(response);
      if (!(rate > 0)) return 0;
      const fechaTasa = body?.fechaTasa ?? body?.fecha_tasa;
      if (fechaTasa != null && String(fechaTasa).trim() !== '') {
        const age = daysBetweenYmd(fechaTasa, fecha);
        if (!Number.isFinite(age) || age > BCV_REASEGURO_MAX_AGE_DAYS || age < -1) {
          console.warn(`[Patrimonial] Tasa BCV de respaldo descartada (fechaTasa=${fechaTasa}, hoy=${fecha}).`);
          return 0;
        }
      }
      return rate;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[Patrimonial] Error consultando tasa BCV en ${url}: ${msg}`);
  }

  return 0;
}

/**
 * Busca la tasa BCV USD OFICIAL de los días previos (1..lookbackDays) en
 * /api/v1/moneda/tasa-bcv que coincida con la tasa del cliente dentro de la tolerancia.
 * Errores/404 de un día se ignoran y se continúa con el siguiente, dentro de un
 * presupuesto de tiempo acotado.
 * @param {number|string} clientRate
 * @param {{ tolerance?: number, lookbackDays?: number, base?: string }} [options]
 * @returns {Promise<number>} tasa oficial del servidor que coincide, o 0
 */
async function findRecentBcvUsdRateMatching(clientRate, {
  tolerance = 0.005,
  lookbackDays = BCV_MONEDA_LOOKBACK_DAYS,
  base = getBaseUrl(),
} = {}) {
  const target = parsePositiveRate(clientRate);
  const days = Math.max(0, Math.floor(Number(lookbackDays) || 0));
  if (!(target > 0) || days === 0) return 0;

  const fecha = todayCaracasYmd();
  const totalBudget = Math.min(getTimeout(), BCV_RATE_BUDGET_MS);
  const deadline = Date.now() + totalBudget;

  let baseOpts;
  try {
    const authBudget = Math.max(
      Math.min(totalBudget, BCV_RATE_MIN_ATTEMPT_MS),
      Math.floor(totalBudget / 2),
    );
    baseOpts = await awaitWithinBudget(
      axiosOpts({ timeout: totalBudget }),
      authBudget,
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[Patrimonial] Error preparando consulta de tasas BCV previas: ${msg}`);
    return 0;
  }

  for (let back = 1; back <= days; back += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const day = shiftYmd(fecha, -back);
    const url = `${base}/api/v1/moneda/tasa-bcv?fecha=${encodeURIComponent(day)}`;
    const attemptsLeft = days - back + 1;
    const attemptTimeout = Math.max(
      Math.min(remaining, Math.floor(remaining / attemptsLeft)),
      Math.min(remaining, BCV_RATE_MIN_ATTEMPT_MS),
    );
    try {
      const response = trackResponse(
        await axios.get(url, { ...baseOpts, timeout: attemptTimeout }),
      );
      if (response.status >= 200 && response.status < 300) {
        const body = response.data?.data ?? response.data;
        const rate = parsePositiveRate(body?.ptasa ?? body?.tasa ?? body?.ptasamon);
        if (rate > 0 && Math.abs(target - rate) / rate <= tolerance) {
          console.warn(`[Patrimonial] Tasa de la cotización coincide con la tasa BCV oficial del ${day} (${rate}); se usa esa tasa oficial.`);
          return rate;
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[Patrimonial] Error consultando tasa BCV en ${url}: ${msg}`);
    }
  }

  return 0;
}

/**
 * Normaliza y agrega las coberturas retornadas por spCalculoRiesgoGeneral / quote-generalRisks.
 * @param {Array<object>|object} rawData
 * @param {number} [ptasamonFallback=0]
 * @returns {{ mprima: number, mprimaext: number, ptasa: number, sumaAsegurada: number, coberturas: Array<object> }}
 */
function aggregateQuoteData(rawData, ptasamonFallback = 0) {
  const fallbackRate = parsePositiveRate(ptasamonFallback);
  if (!rawData) {
    return { mprima: 0, mprimaext: 0, ptasa: fallbackRate, sumaAsegurada: 0, coberturas: [] };
  }

  function normalizeItem(row) {
    const primaExt = Number(row.mprimaext ?? row.prima ?? 0);
    const primaBs = Number(row.mprima ?? 0);
    const suma = Number(row.msuma ?? row.msumaasegext ?? row.msumaaseg ?? row.sumaAsegurada ?? row.msumamax ?? 0);
    const name = String(row.xcobertura ?? row.name ?? row.xdescripcion_l ?? row.xdescripcion ?? '').trim();

    return {
      ccobertura: row.ccobertura != null ? String(row.ccobertura).trim() : undefined,
      name,
      xcobertura: name,
      prima: primaExt,
      mprima: primaBs,
      mprimaext: primaExt,
      sumaAsegurada: suma || null,
      msuma: suma || null,
      msumamax: row.msumamax != null ? Number(row.msumamax) : undefined,
      msumamin: row.msumamin != null ? Number(row.msumamin) : undefined,
      cproducto: row.cproducto != null ? String(row.cproducto).trim() : undefined,
    };
  }

  // Si ya viene pre-calculado con mprima / mprimaext
  if (!Array.isArray(rawData) && (rawData.mprima != null || rawData.mprimaext != null)) {
    const rawCob = Array.isArray(rawData.coberturas) ? rawData.coberturas : (Array.isArray(rawData.data) ? rawData.data : []);
    const normalizedCoberturas = rawCob.map(normalizeItem);
    const mprima = Number(rawData.mprima ?? 0);
    const mprimaext = Number(rawData.mprimaext ?? 0);
    let covPtasa = 0;
    for (const row of rawCob) {
      covPtasa = parsePositiveRate(row?.ptasa) || parsePositiveRate(row?.ptasamon);
      if (covPtasa > 0) break;
    }
    const ptasa =
      parsePositiveRate(rawData.ptasa) ||
      parsePositiveRate(rawData.ptasamon) ||
      covPtasa ||
      fallbackRate ||
      deriveRateFromAmounts(mprima, mprimaext);
    return {
      mprima,
      mprimaext,
      ptasa,
      sumaAsegurada: Number(rawData.sumaAsegurada ?? rawData.msuma ?? 0),
      coberturas: normalizedCoberturas,
    };
  }

  const items = Array.isArray(rawData) ? rawData : (rawData.data ?? rawData.recordset ?? rawData.coberturas ?? []);
  let totalPrimaExt = 0;
  let totalPrimaBs = 0;
  let maxSuma = 0;
  let rowPtasa = parsePositiveRate(!Array.isArray(rawData) ? (rawData.ptasa ?? rawData.ptasamon) : 0);

  const coberturas = items.map((row) => {
    const mapped = normalizeItem(row);
    if (mapped.sumaAsegurada && mapped.sumaAsegurada > maxSuma) maxSuma = mapped.sumaAsegurada;
    totalPrimaExt += mapped.mprimaext;
    totalPrimaBs += mapped.mprima;
    if (!rowPtasa) {
      rowPtasa = parsePositiveRate(row.ptasa) || parsePositiveRate(row.ptasamon);
    }
    return mapped;
  });

  const ptasa = rowPtasa || fallbackRate || deriveRateFromAmounts(totalPrimaBs, totalPrimaExt);

  return {
    mprima: totalPrimaBs || (ptasa > 0 ? Number((totalPrimaExt * ptasa).toFixed(2)) : 0),
    mprimaext: totalPrimaExt,
    ptasa,
    sumaAsegurada: maxSuma || 0,
    coberturas,
  };
}

/**
 * Cotiza un plan de Riesgos Generales / Patrimonial.
 * POST /api/v1/partner/starter/patrimonial/quote (QuoteGeneralRisksDto)
 * @param {{ cramo?: number, cplan: string, ptasamon?: number, cuotas?: number, ifrecuencia?: string, pdescuento?: number, precargo?: number, cproductor?: string | number, centidad?: string, citem?: string | number }} params
 */
async function quoteGeneralRisks({
  cramo = DEFAULT_RAMO,
  cplan,
  ptasamon,
  cuotas = 1,
  ifrecuencia = 'A',
  pdescuento = 0,
  precargo = 0,
  cproductor,
  centidad,
  citem,
}) {
  const base = getBaseUrl();
  const url = `${base}/api/v1/partner/starter/patrimonial/quote`;
  const payload = {
    cramo: Number(cramo || DEFAULT_RAMO),
    cplan: String(cplan).trim(),
    cuotas: Number(cuotas || 1),
    ifrecuencia: String(ifrecuencia || 'A').trim().toUpperCase(),
    pdescuento: Number(pdescuento || 0),
    precargo: Number(precargo || 0),
  };
  const explicitRate = parsePositiveRate(ptasamon);
  const resolvedPtasamon = explicitRate || await fetchCurrentBcvUsdRate(base);
  if (!(resolvedPtasamon > 0)) {
    const err = new Error('No se pudo obtener la tasa BCV vigente para cotizar. Intente nuevamente.');
    err.code = 'BCV_RATE_UNAVAILABLE';
    err.httpStatus = 503;
    err.endpoint = '/api/v1/moneda/tasa-bcv';
    throw err;
  }
  payload.ptasamon = resolvedPtasamon;
  if (cproductor != null && String(cproductor).trim() !== '') {
    const prodNum = parseInt(String(cproductor).replace(/\D/g, ''), 10);
    payload.cproductor = prodNum || String(cproductor).trim();
  }
  if (centidad != null && String(centidad).trim() !== '') {
    payload.centidad = String(centidad).trim();
  }
  if (citem != null && String(citem).trim() !== '') {
    payload.citem = String(citem).trim();
  }

  const ts = new Date().toISOString();
  console.log(`[Patrimonial][${ts}] -> quote ${JSON.stringify(payload)}`);
  const t0 = Date.now();

  const response = trackResponse(
    await axios.post(url, payload, await axiosOpts()),
  );
  const elapsed = Date.now() - t0;

  const data = response.data;
  const ok = response.status >= 200 && response.status < 300 && data?.status !== false;
  console.log(`[Patrimonial][${ts}] <- quote ${response.status} ${ok ? 'ok' : 'FAIL'} in ${elapsed}ms`);

  if (ok) {
    const rawResult = data?.data ?? data?.recordset ?? data;
    const responseRate = parsePositiveRate(data?.ptasa ?? data?.ptasamon);
    const aggregated = aggregateQuoteData(rawResult, responseRate || payload.ptasamon);
    return {
      status: true,
      data: Array.isArray(data?.data) ? data.data : aggregated.coberturas,
      recordset: data?.recordset ?? (Array.isArray(data?.data) ? data.data : []),
      ...aggregated,
      raw: data,
    };
  }

  throw buildError(response.status, data, '/quote');
}

/**
 * Emite una póliza de Riesgos Generales / Patrimonial.
 * POST /api/v1/partner/starter/patrimonial/emit (CreateEmissionGeneralRiskDto)
 * @param {object} payload - Payload formateado con keys, tomador, asegurado, bien_asegurado, suma_asegurada, etc.
 */
async function createEmissionGeneralRisk(payload) {
  const base = getBaseUrl();
  const url = `${base}/api/v1/partner/starter/patrimonial/emit`;

  const ts = new Date().toISOString();
  console.log(`[Patrimonial][${ts}] -> generalRisks emit cplan=${payload.keys?.cplan ?? '?'} cramo=${payload.keys?.cramo ?? '?'}`);
  const t0 = Date.now();

  const response = trackResponse(
    await axios.post(url, payload, await axiosOpts()),
  );
  const elapsed = Date.now() - t0;

  const data = response.data;
  const ok = response.status >= 200 && response.status < 300 && data?.status !== false;
  console.log(`[Patrimonial][${ts}] <- emit ${response.status} ${ok ? 'ok' : 'FAIL'} in ${elapsed}ms`);

  if (ok) {
    const result = data?.result ?? data?.data ?? data;
    const cnpoliza = String(result.cnpoliza ?? result.number ?? '').trim();
    const cnrecibo = String(result.cnrecibo ?? '').trim();
    const urlpoliza = String(result.urlpoliza ?? result.documentUrl ?? '').trim();
    const lapso = Number(result.lapso ?? result.fanopol ?? new Date().getFullYear());
    const mes = String(result.mes ?? result.fmespol ?? String(new Date().getMonth() + 1).padStart(2, '0'));
    const ncuota = Number(result.ncuota ?? 1);
    const message = String(result.message ?? data?.message ?? 'Póliza generada exitosamente');

    if (!cnpoliza && !cnrecibo && !urlpoliza) {
      throw buildError(response.status, { message: 'Respuesta de emisión inválida: cnpoliza/cnrecibo faltantes' }, '/emit');
    }

    return {
      status: true,
      message,
      cnpoliza,
      urlpoliza,
      lapso,
      mes,
      cnrecibo,
      ncuota,
      fanopol: lapso,
      fmespol: mes,
      raw: data,
    };
  }

  throw buildError(response.status, data, '/emit');
}

async function savePolicyObservacion({ cnpoliza, fanopol, fmespol, xobserva, cusuario, authToken }) {
  const text = String(xobserva ?? '').trim().slice(0, 255);
  if (!text) return { saved: false, skipped: true };
  const mesStr = String(fmespol ?? '').trim();
  const mes = /^\d{1,2}$/.test(mesStr) ? Number(mesStr) : NaN;
  const fano = Number(fanopol);
  if (
    typeof cnpoliza !== 'string' || cnpoliza.trim() === ''
    || !Number.isFinite(fano) || fano <= 0
    || !(mes >= 1 && mes <= 12)
  ) {
    console.warn('[Patrimonial] No se guarda la observación: faltan llaves de póliza (cnpoliza/fanopol/fmespol).');
    return { saved: false, reason: 'MISSING_POLICY_KEYS' };
  }
  // Sin default hardcodeado: la base de SysIP-backend debe venir del mismo ambiente.
  const base = String(
    process.env.LAMUNDIAL_CARDS_URL || process.env.LAMUNDIAL_EMISSION_URL || process.env.LAMUNDIAL_BASE_URL || '',
  ).trim().replace(/\/$/, '');
  if (!base) {
    console.warn('[Patrimonial] No se guarda la observación: falta LAMUNDIAL_CARDS_URL / LAMUNDIAL_EMISSION_URL.');
    return { saved: false, reason: 'MISSING_SYSIP_URL' };
  }
  const token = typeof authToken === 'string' ? authToken.replace(/^Bearer\s+/i, '').trim() : '';
  if (!token) {
    console.warn('[Patrimonial] No se guarda la observación: falta token Nexus de autenticación.');
    return { saved: false, reason: 'MISSING_AUTH_TOKEN' };
  }
  try {
    const response = await axios.post(
      base + '/api/v1/changes/poliza/observacion',
      { cnpoliza, fanopol, fmespol, xobserva: text, cusuario },
      { timeout: 3000, headers: { Authorization: `Bearer ${token}` } },
    );
    if (response.data?.status !== true) throw new Error('SysIP rechazó la observación');
    const rawUpdated = response.data?.data?.updated ?? response.data?.updated;
    let count;
    if (rawUpdated !== undefined) {
      count = Array.isArray(rawUpdated) ? Number(rawUpdated[0]) : Number(rawUpdated);
      if (!Number.isFinite(count) || count <= 0) {
        console.warn('[Patrimonial] SysIP no actualizó ninguna póliza con la observación.');
        return { saved: false, updated: 0 };
      }
    }
    return { saved: true, ...(rawUpdated !== undefined ? { updated: count } : {}) };
  } catch (error) {
    console.warn('[Patrimonial] No se pudo guardar la observación:', error.message);
    return { saved: false };
  }
}

module.exports = {
  savePolicyObservacion,
  getPlanesPatrimonial,
  quoteGeneralRisks,
  createEmissionGeneralRisk,
  aggregateQuoteData,
  fetchCurrentBcvUsdRate,
  findRecentBcvUsdRateMatching,
  DEFAULT_RAMO,
};
