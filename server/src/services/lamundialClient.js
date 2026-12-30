/**
 * Cliente HTTP de La Mundial de Seguros (API externa RCV).
 *
 * Endpoints (POST, header `apikey`, JSON):
 *   - getCotizacionAuto   -> { mprima, mprimaext, ptasa }
 *   - createEmissionAuto  -> { cnpoliza, cnrecibo, urlpoliza, ncuota }
 *
 * URLs y credenciales: variables LAMUNDIAL_QUOTE_* / LAMUNDIAL_EMISSION_* en .env.
 * La Mundial responde 200 con `status: false` cuando hay error de negocio.
 */
const axios = require('axios');
const { normalizePolizaRcv } = require('./polizaRcv');

const DEFAULT_TIMEOUT = 30_000;
const INMA_PREFIX = process.env.LAMUNDIAL_INMA_PREFIX || '/CorreccionCalculo/api/v1/inma';
const LEGACY_PATH_PREFIX = process.env.LAMUNDIAL_PATH_PREFIX || '/CorreccionCalculo/api/v1/external';

let _inmaClient = null;
let _inmaClientCfg = null;
let _legacyClient = null;
let _legacyClientCfg = null;

/**
 * Configuración de cotización HTTP (getCotizacionAuto).
 * @returns {{ baseUrl: string, pathPrefix: string, apikey: string, basicAuth: string, timeout: number }}
 */
function getQuoteConfig() {
  const baseUrl = (
    process.env.LAMUNDIAL_QUOTE_URL ||
    process.env.LAMUNDIAL_EMISSION_URL ||
    process.env.LAMUNDIAL_BASE_URL ||
    ''
  ).replace(/\/$/, '');
  return {
    baseUrl,
    pathPrefix: (
      process.env.LAMUNDIAL_QUOTE_PATH_PREFIX ||
      process.env.LAMUNDIAL_EMISSION_PATH_PREFIX ||
      '/api/v1/external'
    ).replace(/\/$/, ''),
    apikey: (
      process.env.LAMUNDIAL_QUOTE_APIKEY ||
      process.env.LAMUNDIAL_EMISSION_APIKEY ||
      process.env.LAMUNDIAL_APIKEY ||
      ''
    ).trim(),
    basicAuth: (process.env.LAMUNDIAL_BASIC_AUTH || '').trim(),
    timeout: parseInt(process.env.LAMUNDIAL_TIMEOUT_MS, 10) || DEFAULT_TIMEOUT,
  };
}

/**
 * Configuración de emisión HTTP (createEmissionAuto).
 */
function getEmissionConfig() {
  const baseUrl = (process.env.LAMUNDIAL_EMISSION_URL || process.env.LAMUNDIAL_BASE_URL || '').replace(/\/$/, '');
  return {
    baseUrl,
    pathPrefix: (process.env.LAMUNDIAL_EMISSION_PATH_PREFIX || '/api/v1/external').replace(/\/$/, ''),
    apikey: (
      process.env.LAMUNDIAL_EMISSION_APIKEY ||
      process.env.LAMUNDIAL_APIKEY ||
      ''
    ).trim(),
    basicAuth: (process.env.LAMUNDIAL_BASIC_AUTH || '').trim(),
    timeout: parseInt(process.env.LAMUNDIAL_TIMEOUT_MS, 10) || DEFAULT_TIMEOUT,
  };
}

/** Cliente legacy (INMA / rutas CorreccionCalculo). */
function getLegacyConfig() {
  return {
    baseUrl: (process.env.LAMUNDIAL_BASE_URL || '').replace(/\/$/, ''),
    apiKey: (process.env.LAMUNDIAL_APIKEY || '').trim(),
    timeout: parseInt(process.env.LAMUNDIAL_TIMEOUT_MS, 10) || DEFAULT_TIMEOUT,
  };
}

function getClient() {
  const cfg = getLegacyConfig();
  if (_legacyClient && _legacyClientCfg &&
      _legacyClientCfg.baseUrl === cfg.baseUrl &&
      _legacyClientCfg.apiKey === cfg.apiKey &&
      _legacyClientCfg.timeout === cfg.timeout) {
    return _legacyClient;
  }
  if (!cfg.apiKey) {
    const err = new Error('LAMUNDIAL_APIKEY no configurada en .env');
    err.code = 'LAMUNDIAL_APIKEY_MISSING';
    throw err;
  }
  if (!cfg.baseUrl) {
    const err = new Error('LAMUNDIAL_BASE_URL no configurada en .env');
    err.code = 'LAMUNDIAL_BASE_URL_MISSING';
    throw err;
  }
  _legacyClient = axios.create({
    baseURL: `${cfg.baseUrl}${LEGACY_PATH_PREFIX}`,
    timeout: cfg.timeout,
    headers: {
      'Content-Type': 'application/json',
      apikey: cfg.apiKey,
    },
    validateStatus: () => true,
  });
  _legacyClientCfg = cfg;
  return _legacyClient;
}

function getEmissionClient() {
  const cfg = getEmissionConfig();
  if (!cfg.baseUrl) {
    const err = new Error('LAMUNDIAL_EMISSION_URL no configurada en .env');
    err.code = 'LAMUNDIAL_EMISSION_URL_MISSING';
    throw err;
  }
  if (!cfg.apikey) {
    const err = new Error('LAMUNDIAL_EMISSION_APIKEY no configurada en .env');
    err.code = 'LAMUNDIAL_APIKEY_MISSING';
    throw err;
  }
  const headers = {
    'Content-Type': 'application/json',
    apikey: cfg.apikey,
  };
  if (cfg.basicAuth) headers.Authorization = cfg.basicAuth;
  return axios.create({
    baseURL: `${cfg.baseUrl}${cfg.pathPrefix}`,
    timeout: cfg.timeout,
    headers,
    validateStatus: () => true,
  });
}

/**
 * Extrae mensaje de error desde la estructura anidada de La Mundial.
 * Formato observado:
 *   { status: false, result: { error: true, result: { error: "<msg>" } } }
 * y a veces:
 *   { status: false, result: { error: "<msg>" } }
 */
function extractErrorMessage(data) {
  if (!data) return 'Sin respuesta';
  if (typeof data === 'string') {
    const s = data.trim();
    if (s.startsWith('<')) return 'La Mundial devolvió HTML (endpoint no encontrado o error de proxy)';
    return s.slice(0, 300);
  }
  const inner = data.result?.result?.error;
  if (typeof inner === 'string' && inner.trim()) return inner.trim();
  if (typeof inner === 'number' || typeof inner === 'boolean') {
    return String(data.result?.result?.message || data.result?.message || inner);
  }
  const mid = data.result?.error;
  if (typeof mid === 'string' && mid.trim()) return mid.trim();
  if (typeof mid === 'object' && mid?.message) return String(mid.message);
  if (data.result?.message) return String(data.result.message);
  if (data.message) return String(data.message);
  if (data.error && typeof data.error === 'string') return data.error;
  try {
    const snippet = JSON.stringify(data).slice(0, 400);
    if (snippet && snippet !== '{}') return `Respuesta La Mundial: ${snippet}`;
  } catch (_) { /* ignore */ }
  return 'Error desconocido La Mundial';
}

/**
 * Construye un Error tipado a partir de la respuesta de La Mundial.
 * Detecta categorias conocidas para que el orquestador pueda mapearlas a
 * codigos HTTP/UX especificos en el frontend.
 */
function buildLaMundialError(httpStatus, data, context) {
  const message = extractErrorMessage(data);
  const lower = message.toLowerCase();

  let code = 'LAMUNDIAL_ERROR';
  if (lower.includes('column name') || lower.includes('number of supplied values')) {
    code = 'LAMUNDIAL_SP_OUTDATED';
  } else if (
    lower.includes('poliza vigente') ||
    lower.includes('póliza vigente') ||
    lower.includes('serial carroceria') ||
    lower.includes('serial carrocería')
  ) {
    // La Mundial usa el mismo mensaje para placa duplicada y serial duplicado.
    code = 'LAMUNDIAL_PLATE_ALREADY_INSURED';
  } else if (lower.includes('faltan campos') || lower.includes('campo requerido')) {
    code = 'LAMUNDIAL_MISSING_FIELDS';
  } else if (httpStatus === 401 || httpStatus === 403) {
    code = 'LAMUNDIAL_UNAUTHORIZED';
  } else if (httpStatus >= 500) {
    code = 'LAMUNDIAL_SERVER_ERROR';
  }

  const err = new Error(message);
  err.code = code;
  err.httpStatus = httpStatus;
  err.endpoint = context?.endpoint;
  err.raw = data;
  return err;
}

function logRequest(endpoint, payloadSummary) {
  const ts = new Date().toISOString();
  console.log(`[LaMundial][${ts}] -> ${endpoint} ${JSON.stringify(payloadSummary)}`);
}

function logResponse(endpoint, httpStatus, durationMs, data) {
  const ts = new Date().toISOString();
  const ok = data?.status === true;
  if (ok) {
    console.log(`[LaMundial][${ts}] <- ${endpoint} ${httpStatus} ok in ${durationMs}ms`);
  } else {
    const bodyPreview =
      typeof data === 'string'
        ? data.slice(0, 500)
        : JSON.stringify(data)?.slice(0, 800);
    console.warn(
      `[LaMundial][${ts}] <- ${endpoint} ${httpStatus} FAIL in ${durationMs}ms: ${extractErrorMessage(data)}`,
    );
    if (bodyPreview) console.warn(`[LaMundial][${ts}] body: ${bodyPreview}`);
  }
}

/**
 * Payload exacto que espera La Mundial en getCotizacionAuto.
 * @param {object} input
 */
function toQuoteApiBody(input) {
  return {
    fano: Number(input.fano),
    cmarca: String(input.cmarca ?? '').trim(),
    cmodelo: String(input.cmodelo ?? '').trim(),
    cversion: String(input.cversion ?? '').trim(),
    cplan: String(input.cplan ?? '').trim(),
    ccategoria_uso: Number(input.ccategoria_uso),
  };
}

/**
 * Cotiza un vehiculo vía POST .../api/v1/external/getCotizacionAuto.
 * Devuelve { mprima, mprimaext, ptasa }.
 *
 * @param {{ cmarca:string, cmodelo:string, cversion:string, fano:number,
 *   cplan:string, ccategoria_uso:number }} input
 */
async function getCotizacionAuto(input) {
  const cfg = getQuoteConfig();
  if (!cfg.baseUrl) {
    const err = new Error('LAMUNDIAL_QUOTE_URL o LAMUNDIAL_EMISSION_URL no configurada en .env');
    err.code = 'LAMUNDIAL_QUOTE_URL_MISSING';
    throw err;
  }
  if (!cfg.apikey) {
    const err = new Error('LAMUNDIAL_QUOTE_APIKEY (o LAMUNDIAL_EMISSION_APIKEY) no configurada en .env');
    err.code = 'LAMUNDIAL_APIKEY_MISSING';
    throw err;
  }

  const endpoint = '/getCotizacionAuto';
  const body = toQuoteApiBody(input);
  const url = `${cfg.baseUrl}${cfg.pathPrefix}${endpoint}`;
  const summary = {
    plan: body.cplan,
    marca: body.cmarca,
    modelo: body.cmodelo,
    version: body.cversion,
    ano: body.fano,
    uso: body.ccategoria_uso,
  };
  logRequest(url, summary);

  const headers = {
    'Content-Type': 'application/json',
    apikey: cfg.apikey,
  };
  if (cfg.basicAuth) headers.Authorization = cfg.basicAuth;

  const t0 = Date.now();
  let response;
  try {
    response = await axios.post(url, body, {
      headers,
      timeout: cfg.timeout,
      validateStatus: () => true,
    });
  } catch (netErr) {
    const err = new Error(`Red no disponible llamando getCotizacionAuto: ${netErr.message}`);
    err.code = 'LAMUNDIAL_NETWORK';
    err.endpoint = endpoint;
    err.cause = netErr;
    throw err;
  }
  const elapsed = Date.now() - t0;
  logResponse(endpoint, response.status, elapsed, response.data);

  if (response.status >= 200 && response.status < 300 && response.data?.status === true) {
    const r = response.data.result || {};
    return {
      mprima: parseFloat(r.mprima),
      mprimaext: parseFloat(r.mprimaext),
      ptasa: Number(r.ptasa),
      _raw: response.data,
    };
  }
  throw buildLaMundialError(response.status, response.data, { endpoint });
}

/**
 * Emite la poliza. Devuelve { cnpoliza, cnrecibo, urlpoliza, ncuota }.
 * Recibe el payload COMPLETO ya construido por policyMapper + valores
 * economicos provenientes de getCotizacionAuto.
 */
async function createEmissionAuto(payload) {
  const client = getEmissionClient();
  const endpoint = '/createEmissionAuto';
  const summary = {
    poliza: payload.poliza,
    plan: payload.plan,
    placa: payload.placa,
    rif_tomador: payload.rif_tomador,
  };
  logRequest(endpoint, summary);

  const t0 = Date.now();
  let response;

  // El nuevo backend en 192.168.10.213 tiene validación estricta (forbidNonWhitelisted: true).
  // Debemos limpiar las propiedades que el mapper agrega pero que el DTO rechaza.
  const cleanPayload = { ...payload };
  const keysToRemove = [
    'mprima', 'mprimaext', 'ptasa', 'dec_diagnos_enferm', 'dec_descrip_enferm',
    'xnombre_tomador', 'xapellido_tomador', 'isexo_tomador',
    'xnombre_titular', 'xapellido_titular', 'isexo_titular', 'mprima_ext'
  ];
  keysToRemove.forEach(k => delete cleanPayload[k]);

  const emCfg = getEmissionConfig();
  console.log(`[createEmissionAuto] → enviando a ${emCfg.baseUrl}${emCfg.pathPrefix}${endpoint}`);
  console.log(`[createEmissionAuto] → payload limpio:`, JSON.stringify(cleanPayload, null, 2));

  try {
    response = await client.post(endpoint, cleanPayload);
  } catch (netErr) {
    console.error(`[createEmissionAuto] ERROR de red: ${netErr.message}`);
    const err = new Error(`Red no disponible llamando ${endpoint}: ${netErr.message}`);
    err.code = 'LAMUNDIAL_NETWORK';
    err.endpoint = endpoint;
    err.cause = netErr;
    throw err;
  }
  const elapsed = Date.now() - t0;
  console.log(`[createEmissionAuto] ← respuesta (${response.status}) en ${elapsed}ms:`, JSON.stringify(response.data));

  if (response.status >= 200 && response.status < 300 && response.data?.status === true) {
    const r = response.data.result || {};
    return {
      cnpoliza: r.cnpoliza,
      cnrecibo: r.cnrecibo,
      urlpoliza: r.urlpoliza,
      polizaRcv: normalizePolizaRcv(r.poliza_rcv),
      ncuota: r.ncuota,
      message: r.message,
      _raw: response.data,
    };
  }
  throw buildLaMundialError(response.status, response.data, { endpoint });
}

// ── Catálogo INMA ─────────────────────────────────────────────────────────────

function getInmaClient() {
  const cfg = getLegacyConfig();
  if (_inmaClient && _inmaClientCfg &&
      _inmaClientCfg.baseUrl === cfg.baseUrl &&
      _inmaClientCfg.apiKey === cfg.apiKey) {
    return _inmaClient;
  }
  if (!cfg.apiKey) {
    const err = new Error('LAMUNDIAL_APIKEY no configurada en .env');
    err.code = 'LAMUNDIAL_APIKEY_MISSING';
    throw err;
  }
  if (!cfg.baseUrl) {
    const err = new Error('LAMUNDIAL_BASE_URL no configurada en .env');
    err.code = 'LAMUNDIAL_BASE_URL_MISSING';
    throw err;
  }
  _inmaClient = axios.create({
    baseURL: `${cfg.baseUrl}${INMA_PREFIX}`,
    timeout: cfg.timeout,
    headers: { 'Content-Type': 'application/json', apikey: cfg.apiKey },
    validateStatus: () => true,
  });
  _inmaClientCfg = cfg;
  return _inmaClient;
}

async function inmaPost(endpoint, body) {
  const client = getInmaClient();
  logRequest(`[INMA]${endpoint}`, body);
  const t0 = Date.now();
  let response;
  try {
    response = await client.post(endpoint, body);
  } catch (netErr) {
    const err = new Error(`Red no disponible llamando INMA ${endpoint}: ${netErr.message}`);
    err.code = 'LAMUNDIAL_NETWORK';
    throw err;
  }
  logResponse(`[INMA]${endpoint}`, response.status, Date.now() - t0, response.data);

  if (response.status >= 200 && response.status < 300 && response.data?.status === true) {
    return response.data.result;
  }
  throw buildLaMundialError(response.status, response.data, { endpoint });
}

/** Rango de años disponibles en el catálogo INMA. */
async function getInmaAnios() {
  const result = await inmaPost('/year', {});
  return result[0] ?? { min: 2000, max: new Date().getFullYear() + 1 };
}

/** Lista de marcas para un año dado. */
async function getInmaMarcas(fano) {
  return inmaPost('/marca', { fano });
}

/** Lista de modelos para un año + cmarca. */
async function getInmaModelos(fano, cmarca) {
  return inmaPost('/modelo', { fano, cmarca });
}

/** Lista de versiones para un año + cmarca + cmodelo. */
async function getInmaVersiones(fano, cmarca, cmodelo) {
  return inmaPost('/version', { fano, cmarca, cmodelo });
}

/**
 * Categorías de uso aplicables a la versión seleccionada.
 * Endpoint: POST /external/getCategoriasUso
 *
 * @param {{ fano:number, cmarca:string, cmodelo:string, cversion:string }} input
 * @returns {Promise<Array<{ ccategoria_uso:number, xcategoria_uso:string }>>}
 */
async function getCategoriasUso({ fano, cmarca, cmodelo, cversion }) {
  const client = getClient();
  const endpoint = '/getCategoriasUso';
  logRequest(endpoint, { fano, cmarca, cmodelo, cversion });

  const t0 = Date.now();
  let response;
  try {
    response = await client.post(endpoint, { fano, cmarca, cmodelo, cversion });
  } catch (netErr) {
    const err = new Error(`Red no disponible llamando ${endpoint}: ${netErr.message}`);
    err.code = 'LAMUNDIAL_NETWORK';
    err.endpoint = endpoint;
    err.cause = netErr;
    throw err;
  }
  logResponse(endpoint, response.status, Date.now() - t0, response.data);

  if (response.status >= 200 && response.status < 300 && response.data?.status === true) {
    const list = response.data.result?.categorias_uso ?? [];
    return Array.isArray(list) ? list : [];
  }
  throw buildLaMundialError(response.status, response.data, { endpoint });
}

module.exports = {
  getCotizacionAuto,
  createEmissionAuto,
  getInmaAnios,
  getInmaMarcas,
  getInmaModelos,
  getInmaVersiones,
  getCategoriasUso,
  // Helpers expuestos para tests / debug:
  _internal: { getClient, getLegacyConfig, getQuoteConfig, getEmissionConfig, extractErrorMessage, buildLaMundialError, LEGACY_PATH_PREFIX, INMA_PREFIX },
};
