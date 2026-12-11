/**
 * Mapper: estado del wizard (frontend) -> payloads de La Mundial.
 *
 * Reglas:
 *   - rif/cedula del API NO lleva prefijo de letra; la letra va aparte en
 *     `tipo_cedula_*` (V|E|J). Limpiamos cualquier prefijo y dejamos solo digitos.
 *   - Fechas en formato YYYY-MM-DD. Aceptamos varios formatos de entrada
 *     (ISO, DD/MM/YYYY, DD-MM-YYYY).
 *   - `placa` mayusculas, sin guiones ni espacios. La Mundial valida 6-8 alfanum.
 *   - mprima/mprimaext/ptasa se usan solo en validacion interna; no se envian a La Mundial.
 *   - Los codigos numericos de catalogo (marca/modelo/version/estado/ciudad)
 *     pasan por `catalogs.js`. Si no se conoce, cae al default validado.
 */

const {
  resolveVehicleCodes,
  resolveUsageCategory,
  resolveStateCode,
  resolveCityCode,
} = require('./catalogs');
const { resolveCusuarioCoberturas } = require('./planesClient');
const { normalizarObservaciones } = require('../lib/observaciones');
const {
  resolveBeneficiarioFinalTomador,
  resolveBeneficiarioFinalTitular,
} = require('./beneficiarioFinal');
const {
  ocrRifDe,
  nombresPJ,
  resolveFechaPJ,
} = require('../lib/personaJuridica');

// ---------- helpers ----------

function onlyDigits(v) {
  if (v == null) return '';
  return String(v).replace(/\D+/g, '');
}

function cleanString(v) {
  if (v == null) return '';
  return String(v).trim();
}

/** Limpia un telefono dejando solo digitos */
function cleanPhone(v) {
  if (v == null) return '';
  return String(v).replace(/\D/g, '');
}

function parseOptionalCode(v) {
  if (v == null || String(v).trim() === '') return null;
  const n = parseInt(String(v).replace(/\D/g, ''), 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Categoría de uso Sis2000 “Más de 12 TM” — paridad SysIP vehicle-form. */
const CCATEGORIA_TONELADAS = 11;
const TONELADAS_MIN_LEGACY = 13;

function resolveNtoneladasForSp(v = {}) {
  const cc = (v.ccategoria_uso != null && v.ccategoria_uso !== '')
    ? parseInt(v.ccategoria_uso, 10)
    : resolveUsageCategory(v.uso);
  if (cc !== CCATEGORIA_TONELADAS) return 0;
  const raw = v.ntoneladas;
  if (raw == null || raw === '' || Number.isNaN(Number(raw))) return TONELADAS_MIN_LEGACY;
  const n = parseInt(String(raw), 10);
  if (!Number.isFinite(n) || n < 12) return TONELADAS_MIN_LEGACY;
  return n;
}

function resolvePrecargorcv(v = {}) {
  const p = v.precargorcv;
  if (p == null || p === '') return 0;
  const n = Number(p);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function buildExpedienteFromDocuments(documents) {
  if (!documents || typeof documents !== 'object') return [];
  const map = {
    cedula: 'CEDULA',
    pasaporte: 'PASAPORTE',
    licencia: 'LICENCIA',
    certificado: 'CERTIFICADO',
    rif: 'RIF',
  };
  const out = [];
  for (const [key, label] of Object.entries(map)) {
    const doc = documents[key];
    if (!doc?.file?.url) continue;
    out.push({
      cdocumento: label,
      xruta: doc.file.url,
      xhash_sha256: doc.hash || null,
    });
  }
  return out;
}

/**
 * Canal alterno La Mundial (ccanalalt / cscanalalt): vacío/ausente → null;
 * valor numérico válido → entero positivo. La API no acepta 0 ni strings vacíos.
 * @param {unknown} value
 * @returns {number|null}
 */
function parseCanalAltOptional(value) {
  if (value === undefined || value === null) return null;
  const s = String(value).trim();
  if (!s) return null;
  const n = parseInt(s, 10);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

function upperPlate(v) {
  return cleanString(v).toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * Normaliza una fecha a YYYY-MM-DD. Retorna '' si no se puede parsear.
 * Acepta:
 *   - ISO completo o YYYY-MM-DD
 *   - DD/MM/YYYY
 *   - DD-MM-YYYY
 */
function normalizeDate(v) {
  if (!v) return null;
  const s = String(v).trim();
  if (!s) return null;
  // YYYY-MM-DD o ISO
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  // DD/MM/YYYY o DD-MM-YYYY
  m = s.match(/^(\d{2})[/\-](\d{2})[/\-](\d{4})$/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  // ultimo intento: Date.parse
  const d = new Date(s);
  if (!Number.isNaN(d.getTime())) {
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }
  return null;
}

/** Fecha de nacimiento desde wizard (fechaNac, fechaNacimiento, fnacimiento…). */
function resolveBirthDate(person) {
  if (!person || typeof person !== 'object') return null;
  const raw =
    person.fechaNac
    ?? person.fechaNacimiento
    ?? person.fnacimiento
    ?? person.fnac
    ?? '';
  return normalizeDate(raw);
}

/**
 * Tipo de cedula: V|E|J. Si llega texto raro lo mapeamos al mas probable.
 */
function normalizeTipoCedula(v) {
  const s = cleanString(v).toUpperCase();
  if (['V', 'E', 'J', 'P', 'G'].includes(s)) {
    // V/E/J son los que documenta La Mundial. G (gobierno) es RIF jurídico de 9 dígitos:
    // va como J; como V el validador lo cortaría en 8.
    if (s === 'G') return 'J';
    return s === 'P' ? 'V' : s;
  }
  return 'V';
}

/**
 * Titular persona natural sin fecha: la toma del OCR de su cédula (cedula_titular) o de la
 * licencia cuando la licencia está a nombre de la misma cédula del titular.
 */
function resolveFnacTitularOcr(state, titular) {
  const docs = state?.documents || {};
  const deCedula = normalizeDate(docs.cedula_titular?.ocr?.fechaNacimiento || '');
  if (deCedula) return deCedula;
  const lic = docs.licencia?.ocr;
  const idTitular = onlyDigits(titular?.identificacion);
  const idLic = onlyDigits(lic?.identificacion);
  if (lic?.fechaNacimiento && idTitular && idLic && idTitular === idLic) {
    return normalizeDate(lic.fechaNacimiento);
  }
  return null;
}

function normalizeSexo(v) {
  const s = cleanString(v).toUpperCase().charAt(0);
  return s === 'F' ? 'F' : 'M';
}

function normalizeEstadoCivil(v) {
  const s = cleanString(v).toUpperCase().charAt(0);
  if (['S', 'C', 'D', 'V'].includes(s)) return s;
  return 'S';
}

function todayYmd() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function genInternalPolicyId(prefix = 'INT') {
  const ts = new Date()
    .toISOString()
    .replace(/[-:T.]/g, '')
    .slice(0, 14); // YYYYMMDDHHMMSS
  const rand = Math.floor(Math.random() * 9000 + 1000);
  return `${prefix}-${ts}-${rand}`;
}

function resolveRcvFrecuencia(state, overrides = {}) {
  return String(
    overrides.frecuencia ||
    state.rcv?.frecuencia ||
    process.env.LAMUNDIAL_FRECUENCIA_DEFAULT ||
    'A',
  ).trim().toUpperCase().charAt(0);
}

function resolveRcvNdias(state, overrides = {}) {
  if (overrides.ndias != null && !Number.isNaN(Number(overrides.ndias))) {
    return Number(overrides.ndias);
  }
  if (state.rcv?.ndias != null && !Number.isNaN(Number(state.rcv.ndias))) {
    return Number(state.rcv.ndias);
  }
  return null;
}

/** RCV nacional y binacional A/M/T/S: cotizar anual (ifrecuencia A). Solo D/B: vigencia corta en SP. */
function quoteUsesPeriodPremium(state, overrides = {}) {
  const freq = resolveRcvFrecuencia(state, overrides);
  return freq === 'D' || freq === 'B';
}

/** Vigencia fdesde/fhasta; ndias null = anual (+1 año). */
function resolveVigencia(femisionYmd, ndias) {
  const fdesde = femisionYmd || todayYmd();
  const base = new Date(`${fdesde}T12:00:00`);
  const fhastaDate = new Date(base);
  const n = ndias != null ? Number(ndias) : null;
  if (n != null && !Number.isNaN(n) && n > 0) {
    fhastaDate.setDate(fhastaDate.getDate() + n);
  } else if (n != null && !Number.isNaN(n) && n < 0) {
    fhastaDate.setDate(fhastaDate.getDate() + Math.abs(n));
  } else {
    fhastaDate.setFullYear(fhastaDate.getFullYear() + 1);
  }
  const fhasta = fhastaDate.toISOString().slice(0, 10);
  return { fdesde, fhasta };
}

/** Póliza RCV: vigencia siempre anual; ndias de maplanes_frec solo aplica a recibos (ifrecuencia). */
function resolveVigenciaAnual(femisionYmd) {
  return resolveVigencia(femisionYmd, null);
}

function resolveMsumaaseg(state, quoteMeta = {}) {
  const fromRcv = state.rcv?.sumaAsegurada;
  if (fromRcv != null && Number(fromRcv) > 0) return Number(fromRcv);
  const fromMeta = quoteMeta.referenceSuma ?? quoteMeta.sumaAsegurada;
  if (fromMeta != null && Number(fromMeta) > 0) return Number(fromMeta);
  const fromVehicle = state.vehicle?.msumaaseg ?? state.vehicle?.mvalor;
  if (fromVehicle != null && Number(fromVehicle) > 0) return Number(fromVehicle);
  return null;
}

function resolveIplaca(v) {
  if (v?.tipoPlaca === 'binacional') return 'B';
  if (v?.tipoPlaca === 'extranjera') return 'E';
  return 'N';
}

/**
 * RCV Binacional (solo vehículos de carga): 1 tripulante fijo. Criterio de La Mundial (16-nov-2026): por la
 * normativa del Ministerio de Transporte de Colombia se cobra un solo tripulante. Va como puestos de la cotización
 * y npuestos de la emisión; Sis2000 cobra el APOV con BINAC_PARAM.PERSONAS (sin bpuestos_informados).
 * null si no es binacional: nacional y extranjera siguen como antes.
 */
const TRIPULANTES_BINACIONAL = 1;
function resolveTripulantesBinacional(state) {
  return resolveIplaca(state?.vehicle) === 'B' ? TRIPULANTES_BINACIONAL : null;
}

/**
 * Placa extranjera: vigencia corta elegida de mavigencias_PR (rcv.vigenciaExt).
 * D = días; M = meses como DATEADD(MONTH) de SQL (31-ene + 1 mes = 28-feb).
 * Las mismas fechas van a la cotización (sp_calculo_auto_nexus) y a la emisión
 * (spCalculoAuto en el recibo), así la prima prorrateada coincide.
 * null si no es placa extranjera o no hay vigencia elegida (→ vigencia anual de siempre).
 */
function resolveVigenciaExtranjera(state, fdesdeYmd) {
  if (resolveIplaca(state?.vehicle) !== 'E') return null;
  const vig = state?.rcv?.vigenciaExt;
  const n = Number(vig?.ntiempo);
  const medida = String(vig?.imedida ?? '').trim().toUpperCase();
  if (!vig || !Number.isFinite(n) || n <= 0 || (medida !== 'D' && medida !== 'M')) return null;
  const fdesde = fdesdeYmd || todayYmd();
  const [y, m, d] = fdesde.split('-').map(Number);
  let fin;
  if (medida === 'D') {
    fin = new Date(Date.UTC(y, m - 1, d + n));
  } else {
    const ultimoDia = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
    fin = new Date(Date.UTC(y, m - 1 + n, Math.min(d, ultimoDia)));
  }
  return { fdesde, fhasta: fin.toISOString().slice(0, 10) };
}

/** Ramo RCV nacional=18; binacional=28 en maplanes (LAMUNDIAL_RAMO_BINACIONAL). */
function resolveRcvCramo(v, metadata = {}) {
  const ramoNacional = parseInt(process.env.LAMUNDIAL_RAMO || '18', 10);
  const ramoBinacional = parseInt(process.env.LAMUNDIAL_RAMO_BINACIONAL || '28', 10);
  if (resolveIplaca(v) === 'B') return ramoBinacional;
  if (metadata.cramo !== undefined && metadata.cramo !== null && String(metadata.cramo).trim() !== '') {
    const n = parseInt(String(metadata.cramo), 10);
    // El token del canal puede traer el ramo de otro producto (ej. 9 de funerario): los planes RCV
    // solo existen en el ramo nacional/binacional y con otro ramo sp_calculo_auto_nexus no cotiza.
    if (n === ramoNacional || n === ramoBinacional) return n;
    if (Number.isFinite(n)) {
      console.warn(`[policyMapper] metadataCanal.cramo=${n} no es RCV (product=${metadata.product ?? '?'}); se usa ${ramoNacional}`);
    }
  }
  return ramoNacional;
}

// ---------- mappers principales ----------

/**
 * Resuelve los códigos INMA desde el estado del vehículo.
 * Prioridad:
 *   1. Códigos explícitos en v.cmarca / v.cmodelo / v.cversion (elegidos por el usuario
 *      en el selector de catálogo INMA del frontend).
 *   2. Resolución estática por texto (v.marca / v.modelo) — fallback para
 *      flujos legacy o precarga por OCR.
 */
function resolveCodesFromVehicle(v) {
  if (v.cmarca && v.cmodelo && v.cversion) {
    // Códigos explícitos: usar directamente sin resolución por texto.
    return {
      cmarca:  String(v.cmarca),
      cmodelo: String(v.cmodelo),
      cversion:String(v.cversion),
      label: `${v.marca || v.cmarca} / ${v.modelo || v.cmodelo}`,
      fallback: false,
    };
  }
  // Fallback: resolución por texto con catálogo estático.
  return resolveVehicleCodes(v.marca, v.modelo);
}

/**
 * Construye payload para getCotizacionAuto desde el wizardState.
 * Solo necesita datos del vehiculo + plan.
 *
 * @param {{ vehicle: object, selectedPlan?: object }} state
 * @param {{ plan?: 'RCVBAS'|'RUSPAT' }} [overrides]
 */
function buildQuoteRequest(state, overrides = {}) {
  const v = state.vehicle || {};
  const codes = resolveCodesFromVehicle(v);
  const ano = parseInt(String(v.año || v.ano || ''), 10);
  if (!ano || Number.isNaN(ano)) {
    return { payload: null, metadata: { error: 'MISSING_YEAR' } };
  }
  const ccategoria_uso = (v.ccategoria_uso != null && v.ccategoria_uso !== '')
    ? parseInt(v.ccategoria_uso, 10)
    : resolveUsageCategory(v.uso);
  const cplan = (
    overrides.plan ||
    state.selectedPlan?.cplan ||
    process.env.LAMUNDIAL_PLAN_DEFAULT ||
    ''
  ).trim();
  const sumaAsegurada = resolveMsumaaseg(state, state.quoteMeta || {});
  const periodQuote = quoteUsesPeriodPremium(state, overrides);

  return {
    payload: {
      fano: ano,
      cmarca: codes.cmarca,
      cmodelo: codes.cmodelo,
      cversion: codes.cversion,
      cplan,
      ccategoria_uso,
      iplaca: resolveIplaca(v),
      ntoneladas: resolveNtoneladasForSp(v),
      precargorcv: resolvePrecargorcv(v),
      cramo: resolveRcvCramo(v, state.metadataCanal || {}),
      // Nacional: prima anual (A); frecuencia solo define recibos en UI/emisión.
      // Binacional/D: ifrecuencia + ndias definen vigencia en sp_calculo_auto_nexus.
      ifrecuencia: periodQuote ? resolveRcvFrecuencia(state, overrides) : 'A',
      ndias: periodQuote ? resolveRcvNdias(state, overrides) : null,
      sumaAsegurada: sumaAsegurada ?? undefined,
      // Placa extranjera: fin de vigencia corta → sp_calculo_auto_nexus prorratea.
      fhasta: resolveVigenciaExtranjera(state, todayYmd())?.fhasta,
    },
    metadata: {
      vehicleLabel: codes.label,
      vehicleFallback: !!codes.fallback,
      vehicleFallbackReason: codes.fallbackReason,
    },
  };
}

/**
 * Construye payload para createEmissionAuto desde el wizardState COMPLETO
 * + valores de cotizacion (mprima, mprimaext, ptasa).
 *
 * @param {object} state - wizardState con tomador, vehicle, selectedPlan, etc.
 * @param {{ mprima:number, mprimaext:number, ptasa:number }} cotizacion
 * @param {{ plan?:string, frecuencia?:string, ndias?:number,
 *   internalPolicyId?:string, fechaEmision?:string, quoteMeta?:object }} [overrides]
 */
/** País de la dirección (mapaises.cpais) o undefined si no viene / no es válido. */
function resolveCpais(v) {
  const n = parseInt(String(v ?? ''), 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function buildEmissionRequest(state, cotizacion, overrides = {}) {
  const tomador = state.tomador || {};
  const v = state.vehicle || {};
  const sameInsured = state.sameInsured !== false;
  const titular = sameInsured ? tomador : (state.asegurado || {});
  const cond = state.hasDriver ? state.conductor : null;
  const ben = state.hasBeneficiary ? state.beneficiario : null;
  const bfTomador = resolveBeneficiarioFinalTomador(state);
  const bfTitular = resolveBeneficiarioFinalTitular(state);

  const codes = resolveCodesFromVehicle(v);
  const ano = parseInt(String(v.año || v.ano || ''), 10) || new Date().getFullYear();

  const metadata = state.metadataCanal || {};
  const pickActor = (...keys) => {
    for (const key of keys) {
      for (const src of [metadata, state]) {
        const val = src?.[key];
        if (val != null && String(val).trim() !== '') return val;
      }
    }
    return undefined;
  };

  const productor = pickActor('cproductor', 'productor') ?? (process.env.LAMUNDIAL_PRODUCTOR || 80080);
  const quoteMeta = overrides.quoteMeta || state.quoteMeta || {};
  const tasasMeta = quoteMeta.tasas || {};
  const cramo = resolveRcvCramo(v, metadata);
  const ctipocanal = metadata.ctipocanal !== undefined && String(metadata.ctipocanal).trim() !== ''
    ? metadata.ctipocanal
    : undefined;
  const ccanalalt = parseCanalAltOptional(pickActor('ccanalalt_in', 'ccanalalt'));
  const cscanalalt = parseCanalAltOptional(pickActor('cscanalalt_in', 'cscanalalt'));
  const preferGestor = (...vals) => {
    const codes = vals
      .map((v) => (v != null ? String(v).trim() : ''))
      .filter(Boolean);
    if (!codes.length) return undefined;
    return codes.find((c) => c.includes('-')) || codes[0];
  };
  const cgestor = preferGestor(pickActor('cgestor'), metadata.cgestor, state.cgestor);
  const cgestorIn = preferGestor(pickActor('cgestor_in'), metadata.cgestor_in, state.cgestor_in);
  const ssoCusuario = pickActor('cusuario');
  const ssoUser = ssoCusuario != null ? parseInt(String(ssoCusuario), 10) : NaN;
  const planesUser = parseInt(String(resolveCusuarioCoberturas(metadata)), 10);
  // Emisión: cusuario del SSO (p.ej. 7 del iframe). 1422/planes solo cotiza.
  const cusuario = Number.isFinite(ssoUser) && ssoUser > 0 && ssoUser !== planesUser
    ? ssoUser
    : (cgestor ? undefined : planesUser);
  const centidadRaw = pickActor('centidad');
  const centidad = centidadRaw != null ? String(centidadRaw).trim().toUpperCase() : undefined;
  const citemRaw = pickActor('citem');
  const citem = citemRaw != null ? String(citemRaw).trim() : undefined;
  const plan = (
    overrides.plan ||
    state.selectedPlan?.cplan ||
    process.env.LAMUNDIAL_PLAN_DEFAULT ||
    'RCVBAS'
  ).trim();
  const frecuencia = resolveRcvFrecuencia(state, overrides);
  const ndias = resolveRcvNdias(state, overrides);
  const fecha_emision = overrides.fechaEmision || todayYmd();
  const iplaca = resolveIplaca(v);
  const vigencia =
    resolveVigenciaExtranjera(state, fecha_emision)
    || ((frecuencia === 'D' || iplaca === 'B') && ndias != null
      ? resolveVigencia(fecha_emision, ndias)
      : resolveVigenciaAnual(fecha_emision));
  const msumaaseg = resolveMsumaaseg(state, quoteMeta);
  const tripulantes = resolveTripulantesBinacional(state);
  const internalId = overrides.internalPolicyId || genInternalPolicyId();
  const rcv = state.rcv || {};
  const selectedCoberturas = resolveSelectedCoberturas(rcv, overrides);
  const coberAdicional = resolvePrimaryCoberAdicional(selectedCoberturas);
  // Observaciones de la póliza (paso Plan de Emisión); Pagos las reenvía dentro de state.rcv.
  const observaciones = normalizarObservaciones(rcv.observaciones);

  const tipo_cedula_tomador = normalizeTipoCedula(tomador.tipoDoc);
  const tipo_cedula_titular = sameInsured
    ? tipo_cedula_tomador
    : (titular.tipoDoc ? normalizeTipoCedula(titular.tipoDoc) : null);

  const fnacTomador = resolveBirthDate(tomador);
  const fnacTitularRaw = sameInsured ? fnacTomador : resolveBirthDate(titular);
  // Paridad SysIP sp_pre_emision: si falta una, hereda de la otra.
  // Persona jurídica (J) sin fecha: fecha de constitución → inscripción del RIF (OCR) → fecha de emisión.
  const tomadorPJ = tipo_cedula_tomador === 'J';
  const titularPJ = tipo_cedula_titular === 'J';
  // La excepción PJ aplica SOLO a la persona con tipoDoc J: una persona natural (V/E) jamás
  // hereda la fecha de inscripción del RIF de la otra parte (daría 0 años → "menor de edad").
  // Titular natural sin fecha: OCR de su cédula → OCR de la licencia si es la misma cédula.
  const fnac_tomador = tomadorPJ
    ? (fnacTomador || resolveFechaPJ(tomador, ocrRifDe(state, 'cedula'), fecha_emision))
    : (fnacTomador || (titularPJ ? null : fnacTitularRaw));
  const fnac_titular = sameInsured
    ? fnac_tomador
    : titularPJ
      ? (fnacTitularRaw || resolveFechaPJ(titular, ocrRifDe(state, 'cedula_titular'), fecha_emision))
      : (fnacTitularRaw || resolveFnacTitularOcr(state, titular) || (tomadorPJ ? null : fnac_tomador));
  const pjTomador = tomadorPJ ? nombresPJ(tomador, ocrRifDe(state, 'cedula')) : null;
  // Titular distinto y persona natural: null (antes caía en pjTomador y recibía la razón social del tomador J).
  const pjTitular = sameInsured
    ? pjTomador
    : (titularPJ ? nombresPJ(titular, ocrRifDe(state, 'cedula_titular')) : null);
  const itipoDiligencia = state.diligencia?.itipoDiligencia || tomador.itipoDiligencia || null;

  // Prioridad: código real del selector (cestado/cciudad) → fallback al mapa estático por texto
  const stateCodeTomador = tomador.cestado   ? parseInt(tomador.cestado, 10)  : resolveStateCode(tomador.estado);
  const cityCodeTomador  = tomador.cciudad   ? parseInt(tomador.cciudad, 10)  : resolveCityCode(tomador.ciudad, stateCodeTomador);
  const stateCodeTitular = sameInsured ? stateCodeTomador
    : (titular.cestado ? parseInt(titular.cestado, 10) : (titular.estado ? resolveStateCode(titular.estado) : null));
  const cityCodeTitular  = sameInsured ? cityCodeTomador
    : (titular.cciudad ? parseInt(titular.cciudad, 10) : (titular.ciudad ? resolveCityCode(titular.ciudad, stateCodeTitular) : null));

  const payload = {
    // No enviar a Nest/SP: cnpoliza_rel debe ir vacío; internalId solo en metadata/logs.
    cramo,
    plan,
    frecuencia,
    ndias,
    fecha_emision,
    fdesde: vigencia.fdesde,
    fhasta: vigencia.fhasta,
    msumaaseg,
    iplaca,
    ...(observaciones ? { observaciones } : {}),

    productor: productor != null ? String(productor) : undefined,
    cusuario,
    ...(cgestor ? { cgestor } : {}),
    ...(cgestorIn ? { cgestor_in: cgestorIn } : {}),
    ...(state.sid ? { sid: String(state.sid).trim() } : {}),
    ...(centidad ? { centidad } : {}),
    ...(citem ? { citem } : {}),
    ...(ctipocanal !== undefined ? { ctipocanal } : {}),
    ccanalalt,
    cscanalalt,

    // Tomador
    tipo_cedula_tomador,
    rif_tomador: onlyDigits(tomador.identificacion),
    nombre_tomador: pjTomador ? pjTomador.nombre : cleanString(tomador.nombre),
    apellido_tomador: pjTomador ? pjTomador.apellido : cleanString(tomador.apellido),
    telefono_tomador: cleanPhone(tomador.telefono),
    correo_tomador: cleanString(tomador.email),
    sexo_tomador: normalizeSexo(tomador.sexo),
    fnac_tomador,
    estado_tomador: stateCodeTomador,
    ciudad_tomador: cityCodeTomador,
    direccion_tomador: cleanString(tomador.direccion),
    cprofesion_tomador: parseOptionalCode(tomador.cprofesion),
    cactividad_tomador: parseOptionalCode(tomador.cactividad),
    // Formulario marca ocupacionSeparada cuando cprofesion es profesión (maprofes) y cocupacion ocupación
    // (maocupac). Sin la marca (datos de una versión anterior) cprofesion trae la ocupación.
    bocupacion_separada: tomador.ocupacionSeparada === true,
    cocupacion_tomador: parseOptionalCode(tomador.cocupacion),
    // SP RCV: persona jurídica no admite diligencia simplificada (THROW 99011) → 'C'.
    itipo_diligencia: tomadorPJ ? 'C' : itipoDiligencia,

    // Titular del vehiculo
    tipo_cedula_titular,
    rif_titular: sameInsured ? onlyDigits(tomador.identificacion) : onlyDigits(titular.identificacion),
    nombre_titular: pjTitular ? pjTitular.nombre : (sameInsured ? cleanString(tomador.nombre) : cleanString(titular.nombre)),
    apellido_titular: pjTitular ? pjTitular.apellido : (sameInsured ? cleanString(tomador.apellido) : cleanString(titular.apellido)),
    sexo_titular: sameInsured ? normalizeSexo(tomador.sexo) : (titular.sexo || titularPJ ? normalizeSexo(titular.sexo) : ''),
    fnac_titular,
    estado_titular: stateCodeTitular,
    ciudad_titular: cityCodeTitular,
    // Placa extranjera: país de la dirección (57 Colombia). Nacional/binacional no envían país.
    pais_tomador: iplaca === 'E' ? resolveCpais(tomador.cpais) : undefined,
    pais_titular: iplaca === 'E' ? resolveCpais(sameInsured ? tomador.cpais : titular.cpais) : undefined,
    direccion_titular: sameInsured ? cleanString(tomador.direccion) : cleanString(titular.direccion),
    cprofesion_titular: sameInsured ? parseOptionalCode(tomador.cprofesion) : parseOptionalCode(titular.cprofesion),
    cactividad_titular: sameInsured ? parseOptionalCode(tomador.cactividad) : parseOptionalCode(titular.cactividad),
    cocupacion_titular: sameInsured ? parseOptionalCode(tomador.cocupacion) : parseOptionalCode(titular.cocupacion),
    telefono_titular: sameInsured ? cleanPhone(tomador.telefono) : cleanPhone(titular.telefono),
    correo_titular: sameInsured ? cleanString(tomador.email) : cleanString(titular.email),

    ...(cond ? {
      conductor: {
        icedula_conductor: normalizeTipoCedula(cond.tipoDoc),
        xrif_conductor: Number(onlyDigits(cond.identificacion)),
        xnombre_conductor: cleanString(cond.nombre),
        xapellido_conductor: cleanString(cond.apellido),
        isexo_conductor: normalizeSexo(cond.sexo),
        iestado_civil_conductor: normalizeEstadoCivil(cond.estadoCivil),
        fnac_conductor: resolveBirthDate(cond),
        cestado_conductor: cond.cestado ? parseInt(cond.cestado, 10) : resolveStateCode(cond.estado),
        cciudad_conductor: cond.cciudad ? parseInt(cond.cciudad, 10) : resolveCityCode(cond.ciudad, cond.cestado ? parseInt(cond.cestado, 10) : resolveStateCode(cond.estado)),
        xdireccion_conductor: cleanString(cond.direccion),
        xtelefono_conductor: cleanPhone(cond.telefono),
        xcorreo_conductor: cleanString(cond.email),
      }
    } : {}),

    ...(ben ? {
      beneficiario: {
        icedula_beneficiario: normalizeTipoCedula(ben.tipoDoc),
        xrif_beneficiario: Number(onlyDigits(ben.identificacion)),
        xnombre_beneficiario: cleanString(ben.nombre),
        xapellido_beneficiario: cleanString(ben.apellido),
        isexo_beneficiario: normalizeSexo(ben.sexo),
        iestado_civil_beneficiario: normalizeEstadoCivil(ben.estadoCivil),
        fnac_beneficiario: resolveBirthDate(ben),
        cestado_beneficiario: ben.cestado ? parseInt(ben.cestado, 10) : resolveStateCode(ben.estado),
        cciudad_beneficiario: ben.cciudad ? parseInt(ben.cciudad, 10) : resolveCityCode(ben.ciudad, ben.cestado ? parseInt(ben.cestado, 10) : resolveStateCode(ben.estado)),
        xdireccion_beneficiario: cleanString(ben.direccion),
        xtelefono_beneficiario: cleanPhone(ben.telefono),
        xcorreo_beneficiario: cleanString(ben.email),
      }
    } : {}),

    // Beneficiario final (J): bloque anidado; lo valida nest-api (NEST_BF_JURIDICO).
    ...(bfTomador ? { beneficiario_final: bfTomador } : {}),
    ...(bfTitular ? { beneficiario_final_titular: bfTitular } : {}),

    // Vehiculo
    marca: codes.cmarca,
    xmarca: cleanString(v.marca) || cleanString(v.cmarca) || '',
    modelo: codes.cmodelo,
    xmodelo: cleanString(v.modelo) || cleanString(v.cmodelo) || '',
    version: codes.cversion,
    xversion: cleanString(v.version) || cleanString(v.cversion) || '',
    fano: ano,
    color: cleanString(v.color) || 'Blanco',
    placa: upperPlate(v.placa),
    serial_carroceria: cleanString(v.serial),
    // serial_motor: opcional (String 60, nullable en La Mundial). Se envía vacío si no se provee.
    serial_motor: cleanString(v.serialMotor) || '',
    ccategoria_uso: (v.ccategoria_uso != null && v.ccategoria_uso !== '')
      ? parseInt(v.ccategoria_uso, 10)
      : resolveUsageCategory(v.uso),
    // ntoneladas / precargorcv — paridad SysIP (toneladas solo cat. 11; recargo siempre).
    ntoneladas: resolveNtoneladasForSp(v),
    precargorcv: resolvePrecargorcv(v),
    // Binacional: 1 tripulante fijo → npuestos del SP de emisión (misma base que la cotización).
    ...(tripulantes != null ? { npuestos: tripulantes } : {}),

    coberAdicional,
    ...(() => {
      const t = resolveTasasForCober(coberAdicional, rcv, tasasMeta);
      return {
        tasa_ca: t.tasaCa,
        tasa_pt: t.tasaPt,
        tasa_pp: t.tasaPp,
      };
    })(),

    // Datos economicos (vienen de cotizacion; se envian como Number)
    mprima: Number(cotizacion.mprima),
    mprimaext: Number(cotizacion.mprimaext),
    ptasa: Number(cotizacion.ptasa),

    // Declaraciones legales
    // dec_persona_politica: NOT NULL en La Mundial → 1 si PPE, 0 si no
    dec_persona_politica: (tomador.personaPoliticamenteExpuesta === true) ? '1' : '0',
    // dec_term_y_cod → cterm_y_cod (Sis2000): aceptación real del Formulario (Términos y
    // Condiciones + declaración de fe). Sin el dato (sesión vieja / API) se conserva '1'.
    dec_term_y_cod: (tomador.aceptaTerminos === false || tomador.declaraVeracidad === false) ? '0' : '1',
    dec_diagnos_enferm: null,
    dec_descrip_enferm: null,
    expediente: Array.isArray(state.expediente)
      ? state.expediente
      : buildExpedienteFromDocuments(state.documents),
  };

  return {
    payload,
    metadata: {
      internalPolicyId: internalId,
      vehicleLabel: codes.label,
      vehicleFallback: !!codes.fallback,
      vehicleFallbackReason: codes.fallbackReason,
    },
  };
}

/**
 * Transforma el payload interno al formato POST /api/v1/external/createEmissionAuto.
 * Prima, moneda y tasa los calcula La Mundial desde su BD — no se incluyen en el body.
 * @param {object} p Payload de buildEmissionRequest
 * @param {{ mprima: number, mprimaext: number, ptasa: number }} _cotizacion Reservado (validacion previa en orquestador)
 * @returns {object}
 */
function toLaMundialEmissionPayload(p, _cotizacion) {
  const femision = p.femision || p.fecha_emision || todayYmd();
  const fdesde = p.fdesde || femision;
  let fhasta = p.fhasta;
  if (!fhasta) {
    fhasta = resolveVigenciaAnual(fdesde).fhasta;
  }
  const msumaaseg =
    p.msumaaseg != null && Number(p.msumaaseg) > 0 ? Number(p.msumaaseg) : null;

  const rifTom = parseInt(String(p.rif_tomador).replace(/\D/g, ''), 10);
  const rifTit = parseInt(String(p.rif_titular).replace(/\D/g, ''), 10);
  const ecTom = p.iestado_civil_tomador || p.estado_civil_tomador || 'S';
  const ecTit = p.iestado_civil_titular || p.estado_civil_titular || ecTom;

  const body = {
    cramo: parseInt(p.cramo, 10),
    cplan: p.plan,
    icedula_tomador: p.tipo_cedula_tomador,
    xrif_tomador: rifTom,
    xnombre_tomador: p.nombre_tomador,
    xapellido_tomador: p.apellido_tomador,
    isexo_tomador: p.sexo_tomador,
    iestado_civil_tomador: ecTom,
    fnac_tomador: p.fnac_tomador,
    cestado_tomador: p.estado_tomador,
    cciudad_tomador: p.ciudad_tomador,
    xdireccion_tomador: p.direccion_tomador,
    xtelefono_tomador: p.telefono_tomador,
    xcorreo_tomador: p.correo_tomador,
    icedula_titular: p.tipo_cedula_titular,
    xrif_titular: rifTit,
    xnombre_titular: p.nombre_titular,
    xapellido_titular: p.apellido_titular,
    isexo_titular: p.sexo_titular,
    iestado_civil_titular: ecTit,
    fnac_titular: p.fnac_titular,
    cestado_titular: p.estado_titular,
    cciudad_titular: p.ciudad_titular,
    ...(p.pais_tomador != null ? { cpais_tomador: p.pais_tomador } : {}),
    ...(p.pais_titular != null ? { cpais_titular: p.pais_titular } : {}),
    xdireccion_titular: p.direccion_titular,
    xtelefono_titular: p.telefono_titular || p.telefono_tomador,
    xcorreo_titular: p.correo_titular || p.correo_tomador,
    cmarca: p.marca,
    xmarca: p.xmarca,
    cmodelo: p.modelo,
    xmodelo: p.xmodelo,
    cversion: p.version,
    xversion: p.xversion,
    cano: p.fano,
    xcolor: p.color,
    xplaca: p.placa,
    xsercar: p.serial_carroceria,
    xsermot: p.serial_motor || null,
    ccategoria_uso: p.ccategoria_uso,
    npuestos: p.npuestos ?? 5,
    ntoneladas: p.ntoneladas != null ? p.ntoneladas : 0,
    iplaca: p.iplaca || 'N',
    precargorcv: p.precargorcv ?? 0,
    cpersona_politica: parseInt(p.dec_persona_politica || '0', 10),
    cterm_y_cod: parseInt(p.dec_term_y_cod || '1', 10),
    cproductor: parseInt(p.productor || process.env.LAMUNDIAL_PRODUCTOR || 80080, 10),
    ctipocanal: p.ctipocanal ?? 'E',
    ...(p.cusuario != null && String(p.cusuario).trim() !== ''
      ? { cusuario: parseInt(String(p.cusuario), 10) }
      : {}),
    ...(p.cgestor ? { cgestor: String(p.cgestor).trim() } : {}),
    ...(p.cgestor_in ? { cgestor_in: String(p.cgestor_in).trim() } : {}),
    ...(p.centidad ? { centidad: String(p.centidad).trim().toUpperCase() } : {}),
    ...(p.citem ? { citem: String(p.citem).trim() } : {}),
    ...(p.sid ? { sid: String(p.sid).trim() } : {}),
    msumaaseg,
    ifrecuencia: p.frecuencia || 'A',
    femision,
    fdesde,
    fhasta,
  };

  body.ccanalalt = parseCanalAltOptional(p.ccanalalt);
  body.cscanalalt = parseCanalAltOptional(p.cscanalalt);
  if (p.conductor) body.conductor = p.conductor;
  if (p.beneficiario) body.beneficiario = p.beneficiario;
  if (p.beneficiario_final) body.beneficiario_final = p.beneficiario_final;
  if (p.beneficiario_final_titular) body.beneficiario_final_titular = p.beneficiario_final_titular;
  if (p.coberAdicional) body.coberAdicional = String(p.coberAdicional).trim().toUpperCase();
  const cober = String(p.coberAdicional || 'RC').trim().toUpperCase();
  if (cober === 'CA' && p.tasa_ca != null && Number(p.tasa_ca) > 0) {
    body.tasaCa = Number(p.tasa_ca);
  }
  if (cober === 'PT' && p.tasa_pt != null && Number(p.tasa_pt) > 0) {
    body.tasaPt = Number(p.tasa_pt);
  }
  if (cober === 'PP' && p.tasa_pp != null && Number(p.tasa_pp) > 0) {
    body.tasaPp = Number(p.tasa_pp);
  }

  if (p.itipo_diligencia) body.itipo_diligencia = p.itipo_diligencia;
  if (p.cprofesion_tomador != null) body.cprofesion_tomador = p.cprofesion_tomador;
  if (p.cactividad_tomador != null) body.cactividad_tomador = p.cactividad_tomador;
  if (p.cprofesion_titular != null) body.cprofesion_titular = p.cprofesion_titular;
  if (p.cactividad_titular != null) body.cactividad_titular = p.cactividad_titular;
  if (p.bocupacion_separada) {
    body.bocupacion_separada = true;
    if (p.cocupacion_tomador != null) body.cocupacion_tomador = p.cocupacion_tomador;
    if (p.cocupacion_titular != null) body.cocupacion_titular = p.cocupacion_titular;
  }
  if (Array.isArray(p.expediente) && p.expediente.length > 0) body.expediente = p.expediente;
  // nest-api guarda adpoliza.xobserva tras emitir; vacío no se envía.
  const observaciones = normalizarObservaciones(p.observaciones);
  if (observaciones) body.observaciones = observaciones;

  return body;
}

/** Tasas casco para calculate-plan / emisión — solo la tasa de la cobertura activa (paridad SysIP). */
function resolveTasasForCober(coberAdicional, rcv = {}, tasasMeta = {}) {
  const cober = String(coberAdicional || 'RC').trim().toUpperCase();
  const pick = (rcvKey, metaKey) => {
    const fromRcv = rcv[rcvKey];
    if (fromRcv != null && Number(fromRcv) > 0) return Number(fromRcv);
    const fromMeta = tasasMeta[metaKey];
    if (fromMeta != null && Number(fromMeta) > 0) return Number(fromMeta);
    return 0;
  };
  return {
    tasaCa: cober === 'CA' ? pick('tasaCA', 'tasaCA') : 0,
    tasaPt: cober === 'PT' ? pick('tasaPT', 'tasaPT') : 0,
    tasaPp: cober === 'PP' ? pick('tasaPP', 'tasaPP') : 0,
  };
}

function resolveSelectedCoberturas(rcv = {}, overrides = {}) {
  let selected = [];
  if (Array.isArray(rcv.coberAdicionales) && rcv.coberAdicionales.length > 0) {
    selected = [...new Set(
      rcv.coberAdicionales
        .map((c) => String(c || '').trim().toUpperCase())
        .filter((c) => c && c !== 'RC'),
    )];
  } else if (Array.isArray(overrides.coberAdicionales) && overrides.coberAdicionales.length > 0) {
    selected = overrides.coberAdicionales.map((c) => String(c).trim().toUpperCase()).filter(Boolean);
  } else {
    const one = String(rcv.coberAdicional || overrides.coberAdicional || 'RC').trim().toUpperCase();
    if (one && one !== 'RC') selected = [one];
  }
  if (selected.length <= 1) return selected;
  return [resolvePrimaryCoberAdicional(selected)];
}

/** coberAdicional del SP (prioridad PT > CA > PP > AP si llega legacy multi-select). */
function resolvePrimaryCoberAdicional(selected = []) {
  if (!selected.length) return 'RC';
  const order = ['PT', 'CA', 'PP', 'AP'];
  for (const code of order) {
    if (selected.includes(code)) return code;
  }
  return selected[0];
}

function buildCalculatePlanCoberturasRequest(state, overrides = {}, quoteMeta = {}) {
  const { payload, metadata } = buildQuoteRequest(state, overrides);
  if (!payload?.cplan) {
    return { payload: null, metadata: { error: 'MISSING_PLAN' } };
  }
  const periodQuote = quoteUsesPeriodPremium(state, overrides);
  const ndiasQuote = periodQuote
    ? (payload.ndias ?? resolveRcvNdias(state, overrides))
    : null;
  const { fdesde, fhasta } =
    resolveVigenciaExtranjera(state, todayYmd()) || resolveVigencia(todayYmd(), ndiasQuote);
  const rcv = state.rcv || {};
  const selected = resolveSelectedCoberturas(rcv, overrides);
  const coberAdicional = resolvePrimaryCoberAdicional(selected);
  const suma =
    rcv.sumaAsegurada ??
    payload.sumaAsegurada ??
    quoteMeta.referenceSuma ??
    quoteMeta.sumaAsegurada ??
    undefined;
  const tasasForCober = resolveTasasForCober(coberAdicional, rcv, quoteMeta.tasas || {});
  const tripulantes = resolveTripulantesBinacional(state);

  return {
    payload: {
      cmarca: payload.cmarca,
      cmodelo: payload.cmodelo,
      cversion: payload.cversion,
      cano: payload.fano,
      idPlan: payload.cplan,
      fdesde,
      fhasta,
      uso: payload.ccategoria_uso,
      iplaca: payload.iplaca,
      toneladas: payload.ntoneladas,
      // Binacional: 1 tripulante fijo; sin el campo nest-api usa los puestos del modelo (VInma).
      ...(tripulantes != null ? { puestos: tripulantes } : {}),
      cramo: payload.cramo,
      ifrecuencia: periodQuote
        ? (payload.ifrecuencia ?? resolveRcvFrecuencia(state, overrides))
        : 'A',
      suma: suma != null && Number(suma) > 0 ? Number(suma) : undefined,
      coberAdicional,
      tasaCa: tasasForCober.tasaCa,
      tasaPt: tasasForCober.tasaPt,
      tasaPp: tasasForCober.tasaPp,
      sumaAsegBl: rcv.sumaAsegBl != null ? Number(rcv.sumaAsegBl) : 0,
      sumaAsegAd: rcv.sumaAsegAd != null ? Number(rcv.sumaAsegAd) : 0,
      recargo: 0,
      recargoRcv: payload.precargorcv ?? 0,
      cusuario: resolveCusuarioCoberturas(state.metadataCanal || {}),
    },
    metadata,
  };
}

module.exports = {
  buildQuoteRequest,
  buildCalculatePlanCoberturasRequest,
  buildEmissionRequest,
  toLaMundialEmissionPayload,
  resolveTripulantesBinacional,
  resolveSelectedCoberturas,
  resolvePrimaryCoberAdicional,
  resolveTasasForCober,
  resolveIplaca,
  resolveRcvCramo,
  resolveVigenciaExtranjera,
  // Helpers expuestos para tests:
  _internal: {
    onlyDigits,
    normalizeDate,
    normalizeTipoCedula,
    normalizeSexo,
    upperPlate,
    todayYmd,
    genInternalPolicyId,
    resolveRcvCramo,
  },
};
