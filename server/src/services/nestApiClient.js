/**
 * Cliente HTTP hacia nest-api (puente Exelixi → Sis2000).
 * Cotización, emisión, INMA y valrep sin depender de APIs externas La Mundial.
 */
const axios = require('axios');
const {
  getBaseUrl,
  getBootstrapApiKey,
  buildAuthHeaders,
  trackResponse,
} = require('./nestTokenService');
const { getNestMonitorAppIdHeader } = require('./monitorReporter');
const { normalizePolizaRcv } = require('./polizaRcv');

function getTimeout() {
  return parseInt(process.env.LAMUNDIAL_TIMEOUT_MS, 10) || 60_000;
}

/**
 * Timeout SOLO de la llamada de emisión (createEmissionAuto): nest-api puede tardar ~2 min en responder
 * (Sis2000 + gestor/canal + Club Arys). Cortar antes deja la póliza emitida sin que el flujo lo sepa.
 */
function getEmitTimeout() {
  const n = parseInt(process.env.EMISSION_TIMEOUT_MS, 10);
  return n > 0 ? n : 150_000;
}

/** @deprecated usar buildAuthHeaders() async */
function getApiKey() {
  return getBootstrapApiKey();
}

/** Headers sync legacy — preferir buildAuthHeaders(). */
function buildHeaders(extra = {}) {
  const headers = { 'Content-Type': 'application/json', ...extra };
  const apikey = getBootstrapApiKey();
  if (apikey) headers.apikey = apikey;
  return headers;
}

async function axiosOpts(extra = {}) {
  return {
    headers: {
      ...(await buildAuthHeaders()),
      ...getNestMonitorAppIdHeader(),
    },
    timeout: getTimeout(),
    ...extra,
  };
}

/**
 * Cotiza vía POST /api/v1/valrep/cotizacion (sp_calculo_auto_nexus en Sis2000).
 * @param {object} payload - { cmarca, cmodelo, cversion, fano, cplan, ccategoria_uso, iplaca?, ntoneladas?, cramo? }
 */
function formatNestApiErrorMessage(body, fallback) {
  const raw = body?.message;
  if (Array.isArray(raw)) return raw.join('; ');
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  return fallback;
}

async function getCotizacionViaNestApi(payload) {
  const url = `${getBaseUrl()}/api/v1/valrep/cotizacion`;
  const response = trackResponse(await axios.post(url, payload, await axiosOpts({
    validateStatus: () => true,
  })));

  if (response.status >= 200 && response.status < 300) {
    const data = response.data?.data ?? response.data?.result ?? response.data;
    const mprimaext = Number(data?.mprimaext ?? 0);
    const mprima = Number(data?.mprima ?? 0);
    const ptasa = Number(data?.ptasa ?? 0);
    const referenceSuma = Number(data?.referenceSuma ?? 0) || undefined;
    if (!mprimaext) {
      const err = new Error('Cotización nest-api retornó prima cero.');
      err.code = 'NEST_API_QUOTE_ZERO';
      throw err;
    }
    return { mprima, mprimaext, ptasa, referenceSuma };
  }

  const body = response.data ?? {};
  const err = new Error(
    formatNestApiErrorMessage(body, `HTTP ${response.status} cotizando en nest-api`),
  );
  err.code = 'NEST_API_QUOTE_ERROR';
  err.httpStatus = response.status;
  err.raw = body;
  throw err;
}

function mapMountToCoberturas(mount) {
  if (!Array.isArray(mount)) return [];
  return mount.map((row) => ({
    ccobertura: row.ccobertura,
    name: String(row.xdescripcion_l ?? row.xdescripcion ?? row.ccobertura ?? '').trim(),
    prima: Number(row.prima) || 0,
    sumaAsegurada:
      row.masegurada != null && !Number.isNaN(Number(row.masegurada))
        ? Number(row.masegurada)
        : null,
    cproducto: row.cproducto != null ? String(row.cproducto).trim() : undefined,
    badicional: row.badicional === true,
    xvalor: row.xvalor != null ? String(row.xvalor).trim() : undefined,
  }));
}

const COBER_COMPONENT_MAP = { CA: 'ca', PT: 'pt', PP: 'pp', AP: 'ap' };

/**
 * Prima total USD — pa + componentes seleccionados (uno o varios CA/PT/PP/AP).
 * @param {{ pa?: number, ca?: number, pt?: number, pp?: number, ap?: number }} totals
 * @param {string|string[]} [coberAdicional]
 * @param {Record<string, number>} [componentPremiums] primas por código (CA/PT/PP)
 */
function computeCoverageTotalUsd(totals, coberAdicional = 'RC', componentPremiums = null) {
  const pa = Number(totals?.pa ?? 0);
  const selected = normalizeSelectedCoberturas(coberAdicional);
  if (selected.length === 0) return pa;

  if (componentPremiums && typeof componentPremiums === 'object') {
    let total = pa;
    for (const code of selected) {
      total += Number(componentPremiums[code] ?? 0);
    }
    return total;
  }

  let total = pa;
  for (const code of selected) {
    const key = COBER_COMPONENT_MAP[code];
    if (key) total += Number(totals?.[key] ?? 0);
  }
  return total;
}

/**
 * @param {string|string[]|undefined|null} input
 * @returns {string[]}
 */
function normalizeSelectedCoberturas(input) {
  if (Array.isArray(input)) {
    return [...new Set(
      input
        .map((c) => String(c || '').trim().toUpperCase())
        .filter((c) => c && c !== 'RC'),
    )];
  }
  const one = String(input || 'RC').trim().toUpperCase();
  return one && one !== 'RC' ? [one] : [];
}

/**
 * Tasas casco desde mount — paridad SysIP (cada fila trae tasaCA/PT/PP del plan).
 * @param {object[]} mount
 */
function extractTasasFromMount(mount) {
  if (!Array.isArray(mount) || mount.length === 0) return {};

  const fromRow = (row) => ({
    tasaCA: row?.tasaCA != null ? Number(row.tasaCA) : undefined,
    tasaPT: row?.tasaPT != null ? Number(row.tasaPT) : undefined,
    tasaPP: row?.tasaPP != null ? Number(row.tasaPP) : undefined,
  });

  const coberCA = mount.find((item) => String(item?.ccobertura) === '1');
  if (coberCA?.tasaCA != null) return fromRow(coberCA);

  const withTasa = mount.find(
    (item) => item?.tasaCA != null || item?.tasaPT != null || item?.tasaPP != null,
  );
  if (withTasa) return fromRow(withTasa);

  return {};
}

function buildTasasPayloadForCober(code, basePayload) {
  const upper = String(code || '').toUpperCase();
  return {
    tasaCa: upper === 'CA' ? Number(basePayload.tasaCa ?? 0) : 0,
    tasaPt: upper === 'PT' ? Number(basePayload.tasaPt ?? 0) : 0,
    tasaPp: upper === 'PP' ? Number(basePayload.tasaPp ?? 0) : 0,
  };
}

/**
 * Obtiene prima base (pa) y componentes CA/PT/PP vía calculate-plan (una llamada por tipo).
 * @param {object} basePayload
 * @param {string[]} [optionCodes]
 */
async function fetchCoberturaComponentPremiums(basePayload, optionCodes = ['CA', 'PT', 'PP']) {
  const rcBreakdown = await calculatePlanCoberturasViaNestApi({
    ...basePayload,
    coberAdicional: 'RC',
    tasaCa: 0,
    tasaPt: 0,
    tasaPp: 0,
  });
  const pa = Number(rcBreakdown.pa ?? 0);
  const premiums = {};
  const codes = optionCodes.filter((c) => c && c !== 'RC');
  const tasas = extractTasasFromMount(rcBreakdown.mount);
  const enrichedPayload = {
    ...basePayload,
    tasaCa: tasas.tasaCA ?? basePayload.tasaCa ?? 0,
    tasaPt: tasas.tasaPT ?? basePayload.tasaPt ?? 0,
    tasaPp: tasas.tasaPP ?? basePayload.tasaPp ?? 0,
  };

  await Promise.all(
    codes.map(async (code) => {
      try {
        const b = await calculatePlanCoberturasViaNestApi({
          ...enrichedPayload,
          coberAdicional: code,
          ...buildTasasPayloadForCober(code, enrichedPayload),
        });
        const key = COBER_COMPONENT_MAP[code];
        premiums[code] = key ? Number(b[key] ?? 0) : 0;
      } catch {
        premiums[code] = 0;
      }
    }),
  );

  return { pa, premiums, rcBreakdown, tasas };
}

/**
 * Desglose por cobertura vía POST /api/v1/valrep/calculate-plan-coberturas.
 * @param {object} payload - buildCalculatePlanCoberturasRequest().payload
 */
async function calculatePlanCoberturasViaNestApi(payload) {
  const url = `${getBaseUrl()}/api/v1/valrep/calculate-plan-coberturas`;
  const response = trackResponse(await axios.post(url, payload, await axiosOpts({
    validateStatus: () => true,
  })));

  const body = response.data ?? {};
  if (response.status >= 200 && response.status < 300 && body.status !== false) {
    const mount = body.mount ?? body.data?.mount ?? [];
    if (!Array.isArray(mount) || mount.length === 0) {
      const err = new Error('calculate-plan-coberturas retornó detalle vacío.');
      err.code = 'NEST_API_COVERAGE_EMPTY';
      throw err;
    }
    return {
      mount,
      pa: Number(body.pa ?? 0),
      /** Prima anual USD de Daños a personas y a cosas: completa en la cuota inicial si no es anual. */
      primaCuotaInicial: Number(body.primaCuotaInicial ?? 0),
      ca: Number(body.ca ?? 0),
      pt: Number(body.pt ?? 0),
      ap: Number(body.ap ?? 0),
      pp: Number(body.pp ?? 0),
      cproducto: body.cproducto,
      boolCA: body.boolCA === true,
      boolPT: body.boolPT === true,
      boolPP: body.boolPP === true,
      boolAP: body.boolAP === true,
      coberturas: mapMountToCoberturas(mount),
    };
  }

  const err = new Error(
    body.message || `HTTP ${response.status} en calculate-plan-coberturas`,
  );
  err.code = 'NEST_API_COVERAGE_ERROR';
  err.httpStatus = response.status;
  err.raw = body;
  throw err;
}

/**
 * Emite vía POST /api/v1/external/createEmissionAuto (SP sp_pre_emision_Automovil_RCV2).
 * @param {object} payload - payload de emisión (policyMapper)
 */
/**
 * GET /api/v1/canal/poliza-por-vehiculo (solo lectura, scope polizas:vehiculo): pólizas de automóvil de un
 * vehículo ingresadas desde `desde` (ISO). Lo usa la recuperación de emisiones con timeout.
 * @returns {Promise<object[]>} filas de nest-api (xplaca, xsercar, edadSegundos, cédulas, plan, fechas, ...)
 */
async function getPolizaPorVehiculoViaNestApi({ placa, serial, desde }) {
  const url = `${getBaseUrl()}/api/v1/canal/poliza-por-vehiculo`;
  const params = { desde };
  if (placa) params.placa = placa;
  if (serial) params.serial = serial;
  // Header apikey y no Bearer: el endpoint exige la clave registrada y la sesión por token no la conserva.
  const response = trackResponse(await axios.get(url, {
    headers: buildHeaders(getNestMonitorAppIdHeader()),
    timeout: getTimeout(),
    params,
    validateStatus: () => true,
  }));
  if (response.status >= 200 && response.status < 300) {
    const data = response.data?.data ?? response.data;
    return Array.isArray(data) ? data : [];
  }
  const err = new Error(formatNestApiErrorMessage(response.data, `poliza-por-vehiculo HTTP ${response.status}`));
  err.httpStatus = response.status;
  throw err;
}

async function createEmissionAutoViaNestApi(payload) {
  const url = `${getBaseUrl()}/api/v1/external/createEmissionAuto`;
  const ts = new Date().toISOString();
  console.log(`[nest-api][${ts}] -> createEmissionAuto placa=${payload.placa ?? payload.xplaca}`);

  const response = trackResponse(await axios.post(url, payload, {
    headers: await buildAuthHeaders(),
    timeout: getEmitTimeout(),
    validateStatus: () => true,
  }));

  console.log(`[nest-api][${new Date().toISOString()}] <- createEmissionAuto HTTP ${response.status}`);

  const body = response.data ?? {};
  const ok = response.status >= 200 && response.status < 300;
  const result = body.result ?? body;

  if (ok && (result.cnpoliza || result.cnrecibo)) {
    return {
      cnpoliza: String(result.cnpoliza ?? ''),
      cnrecibo: String(result.cnrecibo ?? ''),
      urlpoliza: result.urlpoliza || '',
      url_club_arys: result.url_club_arys || '',
      ncuota: result.ncuota || 1,
      message: result.message,
      fanopol: result.fanopol,
      fmespol: result.fmespol,
      cpoliza: result.cpoliza != null ? Number(result.cpoliza) : undefined,
      casegurado: result.casegurado != null ? Number(result.casegurado) : undefined,
      polizaRcv: normalizePolizaRcv(result.poliza_rcv),
      _raw: body,
    };
  }

  const err = new Error(
    body.message || result.message || result.error || `HTTP ${response.status} emitiendo en nest-api`,
  );
  // BENEFICIARIO_FINAL_*: el código y el mensaje de nest-api llegan tal cual al usuario.
  const bfCode = body.code ?? result.code ?? body.error?.code;
  err.code = require('./beneficiarioFinal').isBeneficiarioFinalCode(bfCode)
    ? String(bfCode)
    : mapEmissionNestApiError(err.message);
  err.httpStatus = response.status;
  err.raw = body;
  throw err;
}

function mapEmissionNestApiError(message) {
  const lower = String(message || '').toLowerCase();
  if (lower.includes('póliza rel ya existente') || lower.includes('poliza rel ya existente')) {
    return 'NEST_API_COUNTER_COLLISION';
  }
  if (
    lower.includes('poliza vigente') ||
    lower.includes('póliza vigente') ||
    lower.includes('serial carrocer')
  ) {
    return 'LAMUNDIAL_PLATE_ALREADY_INSURED';
  }
  return 'NEST_API_EMISSION_ERROR';
}

function mapValidatePlateError(message) {
  const lower = String(message || '').toLowerCase();
  if (
    lower.includes('exist') ||
    lower.includes('vigente') ||
    lower.includes('póliza rel') ||
    lower.includes('poliza rel') ||
    lower.includes('serial carrocer') ||
    lower.includes('placa')
  ) {
    return 'PLATE_ALREADY_INSURED';
  }
  return 'VALIDATE_EMISSION_ERROR';
}

function extractValidateAutoResponse(body, httpStatus = 200) {
  const result = body?.result ?? {};
  const failed = httpStatus >= 400 || body?.status === false || result?.status === false;
  const rawMessage = result?.message ?? body?.message;
  const message = Array.isArray(rawMessage)
    ? rawMessage.join('; ')
    : typeof rawMessage === 'string'
      ? rawMessage
      : undefined;
  const rawError = result?.error ?? body?.error;
  const error = Array.isArray(rawError)
    ? rawError.join('; ')
    : typeof rawError === 'string' && rawError !== 'Bad Request'
      ? rawError
      : message;
  return {
    failed,
    message,
    error,
    code: result?.code ?? body?.code,
  };
}

function mapValidateFormatError(message) {
  const lower = String(message || '').toLowerCase();
  if (lower.includes('placa')) return 'INVALID_PLACA_FORMAT';
  if (lower.includes('serial')) return 'INVALID_SERIAL_FORMAT';
  return null;
}

function toClientValidateCode(code, fallbackMessage) {
  const resolved =
    code ||
    mapValidateFormatError(fallbackMessage) ||
    mapValidatePlateError(fallbackMessage);
  if (
    resolved === 'PLATE_ALREADY_INSURED' ||
    resolved === 'SERIAL_ALREADY_INSURED' ||
    resolved === 'VEHICLE_ALREADY_INSURED'
  ) {
    return 'PLATE_ALREADY_INSURED';
  }
  if (resolved === 'INVALID_PLACA_FORMAT' || resolved === 'INVALID_SERIAL_FORMAT') {
    return resolved;
  }
  return resolved;
}

/**
 * Valida placa/serial vía POST /api/v1/external/validateEmissionAuto (speeValidateAutomovilGeneral).
 * @param {object} params - { plan?, placa, serial_carroceria }
 */
async function validateEmissionAutoViaNestApi(params) {
  const url = `${getBaseUrl()}/api/v1/external/validateEmissionAuto`;
  const plan = params.plan || process.env.LAMUNDIAL_PLAN_DEFAULT || 'RCVBAS';
  const payload = {
    plan,
    placa: String(params.placa || '').trim(),
    serial_carroceria: String(params.serial_carroceria || '').trim(),
  };

  const response = trackResponse(await axios.post(url, payload, {
    headers: await buildAuthHeaders(),
    timeout: getTimeout(),
    validateStatus: () => true,
  }));

  const body = response.data ?? {};
  const parsed = extractValidateAutoResponse(body, response.status);

  if (!parsed.failed) {
    return {
      success: true,
      message: parsed.message || 'El vehículo puede asegurarse. No hay póliza vigente con esta placa ni serial.',
    };
  }

  const errorMessage = Array.isArray(parsed.error)
    ? parsed.error[0]
    : String(parsed.error || parsed.message || `HTTP ${response.status}`);
  const err = new Error(errorMessage);
  err.code = toClientValidateCode(
    parsed.code || mapValidateFormatError(errorMessage),
    errorMessage,
  );
  throw err;
}

// ── Moneda (tasa BCV por fecha) ──────────────────────────────────────────────

/**
 * @param {string} fechaYmd YYYY-MM-DD
 * @returns {Promise<{ ptasa: number, fecha: string, source: string }>}
 */
async function getTasaBcvForDateViaNestApi(fechaYmd) {
  const url = `${getBaseUrl()}/api/v1/moneda/tasa-bcv?fecha=${encodeURIComponent(fechaYmd)}`;
  const response = trackResponse(await axios.get(url, await axiosOpts({
    validateStatus: () => true,
  })));

  if (response.status >= 200 && response.status < 300) {
    const data = response.data?.data ?? response.data;
    const ptasa = Number(data?.ptasa ?? 0);
    if (!(ptasa > 0)) {
      const err = new Error('nest-api no retornó tasa BCV válida');
      err.code = 'BCV_RATE_ERROR';
      throw err;
    }
    return {
      ptasa,
      fecha: String(data?.fecha ?? fechaYmd).slice(0, 10),
      source: String(data?.source ?? 'mavamonedas'),
    };
  }

  const body = response.data ?? {};
  const code = body.code || (response.status === 404 ? 'BCV_RATE_NOT_FOUND' : 'NEST_API_BCV_ERROR');
  const err = new Error(
    formatNestApiErrorMessage(body, `HTTP ${response.status} consultando tasa BCV en nest-api`),
  );
  err.code = code;
  err.httpStatus = response.status;
  throw err;
}

// ── INMA (catálogo vehículo) ─────────────────────────────────────────────────

/** @returns {Promise<{ min: number, max: number }>} */
async function getInmaAnios() {
  const { data } = await axios.get(`${getBaseUrl()}/api/v1/inma/anios`, await axiosOpts());
  return data?.data ?? { min: 2000, max: new Date().getFullYear() + 1 };
}

/** @returns {Promise<Array<{ cmarca: string, xmarca: string }>>} */
async function getInmaMarcas(fano) {
  const { data } = await axios.post(
    `${getBaseUrl()}/api/v1/inma/marcas`,
    { fano },
    await axiosOpts(),
  );
  return data?.data?.marcas ?? [];
}

/** @returns {Promise<Array<{ cmodelo: string, cmarca: string, xmodelo: string }>>} */
async function getInmaModelos(fano, cmarca) {
  const { data } = await axios.post(
    `${getBaseUrl()}/api/v1/inma/modelo`,
    { fano, cmarca: String(cmarca).trim() },
    await axiosOpts(),
  );
  return data?.data?.info ?? [];
}

/** @returns {Promise<Array<{ cversion: string, xversion?: string, ctipo?: number }>>} */
async function getInmaVersiones(fano, cmarca, cmodelo) {
  const { data } = await axios.post(
    `${getBaseUrl()}/api/v1/inma/version`,
    { fano, cmarca: String(cmarca).trim(), cmodelo: String(cmodelo).trim() },
    await axiosOpts(),
  );
  return data?.data?.info ?? [];
}

/** @returns {Promise<Array<{ ccategoria_uso: number, xcategoria_uso: string }>>} */
async function getCategoriasUso(fano, cmarca, cmodelo, cversion) {
  const { data } = await axios.post(
    `${getBaseUrl()}/api/v1/inma/categorias-uso`,
    {
      fano,
      cmarca: String(cmarca).trim(),
      cmodelo: String(cmodelo).trim(),
      cversion: String(cversion).trim(),
    },
    await axiosOpts(),
  );
  return data?.data?.categorias_uso ?? [];
}

/** Actividades asociadas / recargo RCV (masustac ramo 18). */
async function getRecargosRcv(cramo = 18) {
  const { data } = await axios.get(
    `${getBaseUrl()}/api/v1/valrep/recargosRCV`,
    await axiosOpts({ validateStatus: () => true }),
  );
  if (data?.status === false) {
    throw new Error(data?.message || 'No se pudo cargar recargos RCV');
  }
  return data?.recargos ?? data?.data?.recargos ?? [];
}

/** Vigencias por tipo de placa (mavigencias_PR). E = extranjera: 15 días a 12 meses con % de prima anual. */
async function getValrepVigencias(iplaca = 'E') {
  const { data } = await axios.get(
    `${getBaseUrl()}/api/v1/valrep/vigencias?iplaca=${encodeURIComponent(iplaca)}`,
    await axiosOpts({ validateStatus: () => true }),
  );
  if (data?.status === false || data?.success === false) {
    throw new Error(data?.message || 'No se pudieron cargar las vigencias');
  }
  return data?.data?.vigencias ?? data?.vigencias ?? [];
}

// ── Valrep (estados, ciudades, listas, frecuencias) ─────────────────────────

function isGeoCatalogPlaceholder(label) {
  const t = String(label ?? '').trim().toUpperCase();
  return t === 'TODO' || t === 'TODOS' || t === 'TODAS';
}

function filterGeoCatalog(items) {
  return (items ?? []).filter((it) => !isGeoCatalogPlaceholder(it.label));
}

/** @returns {Promise<Array<{ code: number|string, label: string }>>} */
async function getValrepStates() {
  const { data } = await axios.get(`${getBaseUrl()}/api/v1/valrep/states`, await axiosOpts());
  const states = data?.data?.states ?? [];
  return filterGeoCatalog(
    states.map((s) => ({ code: s.cestado, label: String(s.xdescripcion_l ?? '').trim() })),
  );
}

/** @param {number|null|undefined} cestado */
async function getValrepCities(cestado) {
  const url = cestado != null
    ? `${getBaseUrl()}/api/v1/valrep/cities?cestado=${parseInt(String(cestado), 10)}`
    : `${getBaseUrl()}/api/v1/valrep/cities`;
  const { data } = await axios.get(url, await axiosOpts());
  const cities = data?.data?.cities ?? [];
  return filterGeoCatalog(
    cities.map((c) => ({ code: c.cciudad, label: String(c.xdescripcion_l ?? '').trim() })),
  );
}

/** Listas valrep `{ cvalor, xdescripcion }` → `{ code, label }`. */
function mapValrepGetList(raw) {
  return (raw ?? [])
    .map((i) => ({ code: String(i.cvalor ?? ''), label: String(i.xdescripcion ?? '').trim() }))
    .filter((it) => it.code !== '' && it.label !== '');
}

/** Profesiones (maprofes) — sp_get_profesiones_nexus. */
async function getValrepProfesiones() {
  const { data } = await axios.get(`${getBaseUrl()}/api/v1/valrep/profesiones`, await axiosOpts());
  return mapValrepGetList(data?.data?.listas);
}

/** Ocupaciones (maocupac) — sp_get_ocupaciones_nexus. */
async function getValrepOcupaciones() {
  const { data } = await axios.get(`${getBaseUrl()}/api/v1/valrep/ocupaciones`, await axiosOpts());
  return mapValrepGetList(data?.data?.listas);
}

/** Actividades económicas (maactivi) — sp_get_actividades_nexus. */
async function getValrepActividades() {
  const { data } = await axios.get(`${getBaseUrl()}/api/v1/valrep/actividades`, await axiosOpts());
  return mapValrepGetList(data?.data?.listas);
}

/** @returns {Promise<Array<{ code: string, label: string }>>} */
async function getValrepList(domain) {
  const response = await axios.post(
    `${getBaseUrl()}/api/v1/valrep/getLists`,
    { cdominio: domain, xtipo_orden: 'ASC' },
    await axiosOpts({ validateStatus: () => true }),
  );
  if (response.status >= 400 || response.data?.status === false) {
    throw new Error(response.data?.message || `HTTP ${response.status} getLists/${domain}`);
  }
  const raw = response.data?.data?.listas ?? [];
  return raw
    .map((i) => ({
      code: String(i.cvalor ?? ''),
      label: String(i.xdescripcion ?? ''),
    }))
    .filter((it) => it.code !== '' && it.label !== '');
}

const RAMO_PERSONAS = 9;
const FRECUENCIAS_PERSONAS_FALLBACK = [{ cvalor: 'A', xdescripcion: 'ANUAL' }];
const FRECUENCIAS_GENERIC_FALLBACK = [
  { cvalor: 'A', xdescripcion: 'Anual' },
  { cvalor: 'S', xdescripcion: 'Semestral' },
  { cvalor: 'T', xdescripcion: 'Trimestral' },
  { cvalor: 'M', xdescripcion: 'Mensual' },
];

/**
 * Frecuencias por plan. Ramo 9 (funerario/personas): si nest-api no tiene
 * filas en maplanes_frec, devolver ANUAL como SysIP persons-alt (nunca 502).
 * @returns {Promise<Array<{ code: string, label: string, ndias?: number|null }>>}
 */
/**
 * Productores / Brokers desde Sis2000 (POST /api/v1/valrep/brokers).
 * Si se indica `cproducto`, solicita la lista filtrada por producto habilitado.
 * @param {string} [cproducto]
 * @returns {Promise<Array<{ code: number, label: string }>>}
 */
async function getValrepBrokers(cproducto) {
  const prod = cproducto != null ? String(cproducto).trim() : '';
  const nestUrl = `${getBaseUrl()}/api/v1/valrep/brokers`;

  let raw = [];

  if (!prod) {
    // Solo el nest-api configurado, con apikey. Sin respaldo a otros ambientes: el respaldo hacia QA
    // devolvía el catálogo de QA en prod (faltaban productores nuevos) y ocultaba el 401/403.
    const response = await axios.post(
      nestUrl,
      {},
      { headers: buildHeaders(getNestMonitorAppIdHeader()), timeout: getTimeout(), validateStatus: () => true },
    );
    if (response.status < 200 || response.status >= 300 || response.data?.status === false) {
      const err = new Error(formatNestApiErrorMessage(response.data, `nest-api brokers HTTP ${response.status}`));
      err.response = { status: response.status };
      throw err;
    }
    raw = response.data?.data?.broker ?? response.data?.broker ?? [];
  } else {
    const body = { cproducto: prod };
    // Sin default hardcodeado: el endpoint de SysIP-backend debe venir del mismo ambiente.
    const sysipBase = String(
      process.env.LAMUNDIAL_CARDS_URL || process.env.LAMUNDIAL_EMISSION_URL || process.env.LAMUNDIAL_BASE_URL || '',
    ).trim().replace(/\/$/, '');
    const sysipPrimary = sysipBase ? `${sysipBase}/api/v1/valrep/brokers` : '';

    // Cuando se pide filtro por producto, consultar primero SysIP-backend (soporta { cproducto }).
    const urls = [...new Set([sysipPrimary, nestUrl].filter(Boolean))];

    let filteredMatched = false;
    let lastError = null;

    for (const url of urls) {
      try {
        const headers = url === nestUrl
          ? buildHeaders(getNestMonitorAppIdHeader())
          : { 'Content-Type': 'application/json' };
        const response = await axios.post(
          url,
          body,
          {
            headers,
            timeout: 10_000,
            validateStatus: () => true,
          },
        );
        if (response.status >= 200 && response.status < 300 && response.data?.status !== false) {
          const list = response.data?.data?.broker ?? response.data?.broker ?? [];
          // Fail-closed: solo se acepta la lista confirmada como filtrada por producto.
          if (response.data?.data?.filtered === true) {
            raw = list;
            filteredMatched = true;
            break;
          }
        }
      } catch (err) {
        lastError = err;
      }
    }

    if (!filteredMatched) {
      const detail = lastError ? `: ${lastError instanceof Error ? lastError.message : String(lastError)}` : '';
      const err = new Error(`No se pudo obtener la lista filtrada de productores para el producto ${prod}${detail}`);
      err.code = 'BROKERS_FILTER_UNAVAILABLE';
      err.httpStatus = 502;
      throw err;
    }
  }

  return raw
    .map((b) => ({
      code: Number(b.cproductor),
      label: String(b.xproductor ?? '').trim(),
    }))
    .filter((it) => it.code > 0 && it.label !== '')
    .sort((a, b) => a.label.localeCompare(b.label));
}

async function getValrepFrecuencias(cplan, cramo) {
  const body = { cplan };
  if (cramo != null) body.cramo = cramo;
  const isPersonas = Number(cramo) === RAMO_PERSONAS;
  const response = await axios.post(
    `${getBaseUrl()}/api/v1/valrep/frecuencia`,
    body,
    await axiosOpts({ validateStatus: () => true }),
  );
  const msg = response.data?.message || `HTTP ${response.status} consultando frecuencias`;
  const emptyPlan = /frecuencias para el plan/i.test(String(msg));
  if ((response.status >= 400 || !response.data?.status) && !(isPersonas && emptyPlan)) {
    throw new Error(msg);
  }
  const payload = response.data.data || response.data || {};
  let rawItems = payload.frecuencias || payload.plan || payload.items || [];
  if (!rawItems.length) {
    rawItems = isPersonas ? FRECUENCIAS_PERSONAS_FALLBACK : FRECUENCIAS_GENERIC_FALLBACK;
  }
  const mapped = rawItems.map((f) => ({
    code: f.cvalor || f.ifrecuencia || f.code,
    label: f.xdescripcion || f.xfrecuencia || f.label || String(f.cvalor || f.ifrecuencia),
    ndias: f.ndias != null && !Number.isNaN(Number(f.ndias)) ? Number(f.ndias) : null,
  }));

  // spBuscaFrecuenciaPlan puede devolver varias filas con el mismo cvalor (A/B/D…).
  const seen = new Set();
  return mapped.filter((item) => {
    const code = String(item.code ?? '').trim();
    if (!code || seen.has(code)) return false;
    seen.add(code);
    return true;
  });
}

/**
 * Consulta proveedores de servicio vía POST /api/v1/partner/starter/proveedores/list.
 * @param {{ cplan?: string|number, cramo?: string|number, centidad?: string, citem?: string|number, cci_rif?: string|number, cclave_num?: number }} [params]
 * @returns {Promise<Array<{ xproveedor: string, xcliente?: string, cci_rif: string|number, cclave_num?: number|null, cplan?: string|null, cramo?: number|null, itiposerv?: string }>>}
 */
async function getValrepProveedores(params = {}) {
  const body = {};
  if (params.cramo != null && params.cramo !== '') {
    const numRamo = Number(params.cramo);
    body.cramo = !Number.isNaN(numRamo) ? numRamo : params.cramo;
  }
  if (params.cplan != null && params.cplan !== '') {
    body.cplan = String(params.cplan).trim();
  }
  if (params.centidad != null && params.centidad !== '') {
    body.centidad = String(params.centidad);
  }
  if (params.citem != null && params.citem !== '') {
    body.citem = params.citem;
  }
  if (params.cci_rif != null && params.cci_rif !== '') {
    body.cci_rif = String(params.cci_rif);
  }
  if (params.cclave_num != null && params.cclave_num !== '') {
    const num = Number(params.cclave_num);
    if (!Number.isNaN(num)) body.cclave_num = num;
  }

  const response = await axios.post(
    `${getBaseUrl()}/api/v1/partner/starter/proveedores/list`,
    body,
    await axiosOpts({ validateStatus: () => true }),
  );

  if (response.status >= 400 || response.data?.status === false) {
    throw new Error(
      response.data?.message ||
        response.data?.error ||
        `HTTP ${response.status} consultando proveedores`,
    );
  }

  const payload = response.data?.data || response.data;
  const rawItems = Array.isArray(payload)
    ? payload
    : payload?.proveedores || payload?.items || payload?.data || [];

  const mapped = rawItems.map((p) => {
    const name = String(p.xcliente || p.xproveedor || p.label || '').trim();
    return {
      xproveedor: name,
      xcliente: name,
      cci_rif: p.cci_rif != null ? (typeof p.cci_rif === 'number' ? p.cci_rif : String(p.cci_rif).trim()) : '',
      cclave_num: p.cclave_num != null && !Number.isNaN(Number(p.cclave_num)) ? Number(p.cclave_num) : null,
      cplan: p.cplan != null ? String(p.cplan).trim() : (params.cplan ? String(params.cplan).trim() : null),
      cramo: p.cramo != null && !Number.isNaN(Number(p.cramo)) ? Number(p.cramo) : (params.cramo ? Number(params.cramo) : null),
      itiposerv: p.itiposerv != null ? String(p.itiposerv).trim() : '',
    };
  });

  const seen = new Set();
  return mapped.filter((item) => {
    const key = `${item.cci_rif}-${item.xproveedor}`;
    if (!item.xproveedor || item.cci_rif === '' || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Inserta dinámicamente el registro del proveedor en la tabla dbo.adproveedor
 * vía POST /api/v1/partner/starter/proveedores/register-policy.
 * @param {object} payload - RegisterPolicyProveedorDto
 */
async function registerPolicyProveedorViaNestApi(payload) {
  const url = `${getBaseUrl()}/api/v1/partner/starter/proveedores/register-policy`;
  const response = trackResponse(
    await axios.post(url, payload, await axiosOpts({ validateStatus: () => true })),
  );

  if (response.status >= 200 && response.status < 300) {
    return response.data;
  }

  const body = response.data ?? {};
  const err = new Error(
    body.message || body.error || `HTTP ${response.status} en register-policy`,
  );
  err.code = 'REGISTER_PROVEEDOR_POLICY_ERROR';
  err.httpStatus = response.status;
  err.raw = body;
  throw err;
}

/**
 * Genera anexo conductor habitual vía POST /api/v1/documents/conductor-habitual.
 * Requiere scope documents:write (Bearer o apikey).
 */
async function generateConductorHabitualViaNestApi(body) {
  const url = `${getBaseUrl()}/api/v1/documents/conductor-habitual`;
  const response = trackResponse(await axios.post(url, body, {
    headers: await buildAuthHeaders(),
    timeout: getTimeout(),
    validateStatus: () => true,
  }));

  if (response.status >= 200 && response.status < 300 && response.data?.url) {
    return String(response.data.url);
  }

  const err = new Error(
    response.data?.message || response.data?.error || `HTTP ${response.status} generando anexo conductor`,
  );
  err.code = 'NEST_API_CONDUCTOR_PDF_ERROR';
  err.httpStatus = response.status;
  err.raw = response.data;
  throw err;
}

/**
 * Envía documentos emitidos por correo vía POST /api/v1/mail/policy-emission.
 * Fire-and-forget desde policyService; no bloquea la respuesta al cliente.
 */
async function sendPolicyEmailViaNestApi(payload) {
  const url = `${getBaseUrl()}/api/v1/mail/policy-emission`;
  const response = trackResponse(await axios.post(url, payload, {
    headers: await buildAuthHeaders(),
    timeout: getTimeout(),
    validateStatus: () => true,
  }));

  if (response.status >= 200 && response.status < 300) {
    return response.data;
  }

  const err = new Error(
    response.data?.error
      || response.data?.message
      || `HTTP ${response.status} enviando correo póliza`,
  );
  err.code = 'NEST_API_MAIL_ERROR';
  err.httpStatus = response.status;
  err.raw = response.data;
  throw err;
}

module.exports = {
  getCotizacionViaNestApi,
  calculatePlanCoberturasViaNestApi,
  mapMountToCoberturas,
  computeCoverageTotalUsd,
  normalizeSelectedCoberturas,
  fetchCoberturaComponentPremiums,
  extractTasasFromMount,
  buildTasasPayloadForCober,
  createEmissionAutoViaNestApi,
  getPolizaPorVehiculoViaNestApi,
  validateEmissionAutoViaNestApi,
  generateConductorHabitualViaNestApi,
  sendPolicyEmailViaNestApi,
  getBaseUrl,
  getApiKey,
  buildHeaders,
  buildAuthHeaders,
  trackResponse,
  getTimeout,
  getEmitTimeout,
  getTasaBcvForDateViaNestApi,
  getInmaAnios,
  getInmaMarcas,
  getInmaModelos,
  getInmaVersiones,
  getCategoriasUso,
  getRecargosRcv,
  getValrepVigencias,
  getValrepStates,
  getValrepCities,
  getValrepList,
  getValrepFrecuencias,
  getValrepProfesiones,
  getValrepOcupaciones,
  getValrepActividades,
  getValrepBrokers,
  getValrepProveedores,
  registerPolicyProveedorViaNestApi,
};
