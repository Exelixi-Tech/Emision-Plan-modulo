const { resolvePersonasCramo } = require('../lib/funerarioPlan');
const { resolveBeneficiarioFinalTomador } = require('./beneficiarioFinal');
const {
  MSG_PASAPORTE_ALFANUMERICO,
  esTipoJuridico,
  esPasaporteAlfanumerico,
  errorPasaporteAlfanumerico,
  cidSiPasaporteAlfanumerico,
  ocrRifDe,
  nombresPJ,
  resolveFechaPJ,
} = require('../lib/personaJuridica');

/**
 * Mapper del producto Funerario (personas): estado del wizard (frontend) ->
 * payload que espera nest-api (CreateEmissionPersonDto, ramo 9).
 *
 * Reglas:
 *   - rif/cedula sin prefijo de letra; la letra va aparte en `tipo_cedula_*`.
 *   - rif_* se envían como Number (la vista usa Numeric(9)).
 *   - Fechas en YYYY-MM-DD.
 *   - El titular es el primer asegurado del flujo (parentesco = 1);
 *     si no hay asegurados, cae al tomador.
 *   - La prima/tasa vienen de la cotización (spCalculoPer) ya calculada.
 */

// ── helpers ──────────────────────────────────────────────────────────────────

function onlyDigits(v) {
  if (v == null) return '';
  return String(v).replace(/\D+/g, '');
}

function digitsToNumber(v) {
  const d = onlyDigits(v);
  return d ? Number(d) : null;
}

function cleanString(v) {
  if (v == null) return '';
  return String(v).trim();
}

function cleanPhone(v) {
  if (v == null) return '';
  return String(v).replace(/\D/g, '');
}

/** Normaliza una fecha a YYYY-MM-DD. Retorna '' si no se puede parsear. */
function normalizeDate(v) {
  if (!v) return '';
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{2})[/\-](\d{2})[/\-](\d{4})$/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  const d = new Date(s);
  if (!Number.isNaN(d.getTime())) {
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }
  return '';
}

/**
 * Tipo de cédula/RIF: V|E|J|G|C. Default V.
 * P (pasaporte) con identificación solo numérica viaja como 'P' (sp_create_maclient_nexus: persona
 * natural, cid 'P-<num>'). Pasaporte alfanumérico también viaja como 'P' (titular/tomador con
 * cid_*; en asegurados adicionales y beneficiarios lo bloquea validatePersonasIdentidades).
 * Sin identificación conserva el comportamiento previo (V).
 */
function normalizeTipoCedula(v, identificacion) {
  const s = cleanString(v).toUpperCase().charAt(0);
  if (s === 'P') {
    return /^[A-Za-z0-9]+$/.test(cleanString(identificacion).replace(/[\s.-]/g, '')) ? 'P' : 'V';
  }
  return ['V', 'E', 'J', 'G', 'C'].includes(s) ? s : 'V';
}

const MSG_SOLO_NATURALES = 'El titular y los asegurados deben ser persona natural (V, E o pasaporte); J, G y C solo se admiten como tomador.';

/** J/G/C por el tipo declarado o por la letra que antecede al número («J-15678901»). */
function esJuridicoDeclarado(p = {}) {
  if (esTipoJuridico(p.tipoDoc)) return true;
  if (cleanString(p.tipoDoc).toUpperCase().charAt(0) === 'P') return false; // pasaporte puede empezar con J/G/C
  return /^\s*[JGC]\s*-?\s*\d/i.test(cleanString(p.identificacion));
}

/**
 * Reglas de identidad de personas (antes de cotizar/validar/emitir). Lista de errores (vacía = OK).
 *  - Persona jurídica (J/G/C) solo como tomador: nunca titular, asegurado ni beneficiario.
 *  - Pasaporte alfanumérico: Sis2000 guarda la identificación en cci_rif NUMERIC (no cabe).
 */
function validatePersonasIdentidades(state = {}) {
  const errors = [];
  const tomador = state.tomador || {};
  const funeral = state.funeral || {};
  const asegurados = Array.isArray(funeral.asegurados) ? funeral.asegurados : [];
  const beneficiarios = Array.isArray(funeral.beneficiarios) ? funeral.beneficiarios : [];
  const titular = asegurados[0] || tomador;

  if (esJuridicoDeclarado(titular)) {
    errors.push(`Titular: ${MSG_SOLO_NATURALES}`);
  }
  asegurados.slice(1).forEach((a, i) => {
    if (esJuridicoDeclarado(a)) errors.push(`Asegurado ${i + 2}: ${MSG_SOLO_NATURALES}`);
  });
  // [benef-juridico 16-nov-2026] Beneficiario de la lista J/G/C (p. ej. empresa con parentesco «Socio (a)»):
  // se admite con RIF de 9 dígitos y razón social, como en SysIP.
  beneficiarios.forEach((b, i) => {
    if (!esTipoJuridico(b.tipoDoc)) return;
    if (onlyDigits(b.identificacion).length !== RIF_JURIDICO_DIGITOS) {
      errors.push(`Beneficiario ${i + 1}: el RIF debe tener la letra y ${RIF_JURIDICO_DIGITOS} dígitos (p. ej. J-400849020).`);
    }
    if (!cleanString(b.nombre || b.razonSocial)) {
      errors.push(`Beneficiario ${i + 1}: la razón social es obligatoria.`);
    }
  });
  // [benef-juridico 16-nov-2026] Beneficiario preferencial (Vida): sí admite J/G/C, con RIF de 9 dígitos.
  const pref = beneficiarioPreferencialActivo(funeral);
  if (pref && esTipoJuridico(pref.tipoDoc) && onlyDigits(pref.identificacion).length !== RIF_JURIDICO_DIGITOS) {
    errors.push(`Beneficiario preferencial: el RIF debe tener la letra y ${RIF_JURIDICO_DIGITOS} dígitos (p. ej. J-123456789).`);
  }
  const conPasaporte = [['Tomador', tomador], ...asegurados.map((a, i) => [i === 0 ? 'Titular' : `Asegurado ${i + 1}`, a]),
    ...beneficiarios.map((b, i) => [`Beneficiario ${i + 1}`, b]),
    ...(pref ? [['Beneficiario preferencial', pref]] : [])];
  for (const [rol, per] of conPasaporte) {
    if (!esPasaporteAlfanumerico(per?.tipoDoc, per?.identificacion)) continue;
    // Titular y tomador: se admite (cid = 'P-' + pasaporte completo, cci_rif = dígitos) si cumple el formato.
    if (rol === 'Tomador' || rol === 'Titular') {
      const err = errorPasaporteAlfanumerico(per.identificacion);
      if (err) errors.push(`${rol}: ${err}`);
    } else {
      errors.push(`${rol}: ${MSG_PASAPORTE_ALFANUMERICO}`);
    }
  }
  return errors;
}

/** RIF jurídico del beneficiario preferencial: letra + 9 dígitos. */
const RIF_JURIDICO_DIGITOS = 9;

/** Beneficiario preferencial del Formulario (Vida) si el usuario lo activó y trae identificación. */
function beneficiarioPreferencialActivo(funeral = {}) {
  if (!funeral || funeral.conBeneficiarioPreferencial !== true) return null;
  const p = funeral.beneficiarioPreferencial;
  if (!p || typeof p !== 'object' || !onlyDigits(p.identificacion)) return null;
  return p;
}

/**
 * [benef-juridico 16-nov-2026] `beneficiario_preferencial` para nest-api (adpoliza.cbeneficiario).
 * Jurídico (J/G/C): nombre = razón social; apellido, sexo, estado civil y fnac en null (como el tomador J).
 * Natural: igual que los demás datos de persona. Sin preferencial activo → undefined (no se envía).
 */
function buildBeneficiarioPreferencial(state = {}) {
  const p = beneficiarioPreferencialActivo(state.funeral || {});
  if (!p) return undefined;
  const tipo = normalizeTipoCedula(p.tipoDoc, p.identificacion);
  const pj = esTipoJuridico(tipo);
  return {
    tipo_cedula: tipo,
    rif: digitsToNumber(p.identificacion),
    nombre: cleanString(pj ? (p.nombre || p.razonSocial) : p.nombre),
    apellido: pj ? null : cleanString(p.apellido),
    sexo: pj ? null : normalizeSexo(p.sexo),
    estado_civil: pj ? null : normalizeEstadoCivil(p.estadoCivil),
    fnac: pj ? null : (normalizeDate(p.fechaNac) || null),
    telefono: cleanPhone(p.telefono),
    correo: cleanString(p.email),
    estado: geoCode(p, 'cestado', 'estado'),
    ciudad: geoCode(p, 'cciudad', 'ciudad'),
    direccion: cleanString(p.direccion),
  };
}

/** Tomador persona jurídica: razón social sin apellido (el SP arma xcliente = nombre + apellido). */
function tomadorPJ(state) {
  const tomador = state.tomador || {};
  if (!esTipoJuridico(tomador.tipoDoc)) return null;
  const ocr = ocrRifDe(state, 'cedula');
  const { nombre } = nombresPJ(tomador, ocr, 'vacio');
  // fnac = constitución (fechaNac/fechaConstitucion del formulario) → inscripción del RIF → null. Nunca ''.
  const fnac = normalizeDate(tomador.fechaConstitucion || tomador.fechaNac) || resolveFechaPJ(tomador, ocr, null) || null;
  return { nombre, apellido: '', fnac };
}

function normalizeSexo(v) {
  const s = cleanString(v).toUpperCase().charAt(0);
  return s === 'F' ? 'F' : 'M';
}

function normalizeEstadoCivil(v) {
  const s = cleanString(v).toUpperCase().charAt(0);
  return s || null; // S|C|D|V… La Mundial valida Char(1)
}

/**
 * Edad en años cumplidos (calendario local).
 * No usa `new Date('YYYY-MM-DD')` (UTC): en VE eso atrasa un día y puede
 * marcar 81 el mismo día del cumpleaños 80.
 */
function edadDesdeFecha(fecha) {
  const iso = normalizeDate(fecha);
  if (!iso) return null;
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const day = Number(m[3]);
  if (mo < 1 || mo > 12 || day < 1 || day > 31) return null;
  const hoy = new Date();
  const hy = hoy.getFullYear();
  const hm = hoy.getMonth() + 1;
  const hd = hoy.getDate();
  let edad = hy - y;
  if (hm < mo || (hm === mo && hd < day)) edad--;
  return edad >= 0 ? edad : null;
}

/** Prefiere fecha de nacimiento; ignora nedad 0 / basura del cliente. */
function resolveNedadAsegurado(a) {
  const fromFecha = edadDesdeFecha(a?.fechaNac ?? a?.fnac ?? a?.fecha_nacimiento);
  if (fromFecha != null) return fromFecha;
  if (a?.nedad_asegurado == null || a.nedad_asegurado === '') return null;
  const n = Number(a.nedad_asegurado);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Canal alterno La Mundial: vacío → null; entero positivo válido. */
function parseCanalAltOptional(value) {
  if (value === undefined || value === null) return null;
  const s = String(value).trim();
  if (!s) return null;
  const n = parseInt(s, 10);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

/**
 * Gestor para personas: SOLO de la metadata verificada del token (no del state ni
 * del caché de actor). Acepta código compuesto de magestor (p. ej. 80080-2166-4563);
 * descarta correos u otros formatos. Sin gestor → null (no se manda nada).
 */
function resolvePersonasGestor(tokenMeta) {
  const m = tokenMeta && typeof tokenMeta === 'object' ? tokenMeta : {};
  for (const raw of [m.cgestor, m.csubitem, m.cgestor_in]) {
    if (raw == null) continue;
    const v = String(raw).trim();
    if (v && v.length <= 50 && /^[0-9A-Za-z-]+$/.test(v)) return v;
  }
  return null;
}

function parseMetric(v) {
  if (v == null || v === '') return null;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

/** Código de catálogo (maprofes / maocupac / maactivi): entero positivo o null. */
function catalogCode(v) {
  if (v == null || String(v).trim() === '') return null;
  const n = parseInt(String(v), 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Profesión, ocupación y actividad económica de una persona del wizard. */
function profesionFields(person) {
  return {
    cprofesion: catalogCode(person?.cprofesion),
    cocupacion: catalogCode(person?.cocupacion),
    cactividad: catalogCode(person?.cactividad),
  };
}

function geoCode(person, codeKey, labelKey) {
  const code = person?.[codeKey];
  if (code != null && String(code).trim() !== '') {
    const n = Number(code);
    if (Number.isFinite(n)) return n;
  }
  const label = person?.[labelKey];
  if (label != null && String(label).trim() !== '' && /^\d+$/.test(String(label).trim())) {
    return Number(label);
  }
  return null;
}

function todayYmd() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function genInternalPolicyId(prefix = 'PER') {
  const ts = new Date().toISOString().replace(/[-:T.]/g, '').slice(0, 14);
  const rand = Math.floor(Math.random() * 9000 + 1000);
  return `${prefix}-${ts}-${rand}`;
}

// ── builders ──────────────────────────────────────────────────────────────────

/**
 * Lista de asegurados normalizada para la cotización (spCalculoPer).
 * @param {object} funeral - state.funeral con `asegurados` (FuneralPerson[]).
 * @returns {Array<{ cparen:number, xrif_asegurado:string, nedad_asegurado:number }>}
 */
function buildAseguradosForQuote(funeral = {}, extras = {}) {
  const lista = Array.isArray(funeral.asegurados) ? funeral.asegurados : [];
  const src = extras.sameInsured !== false
    ? (extras.tomador || {})
    : (extras.asegurado || extras.tomador || {});
  return lista.map((a, idx) => {
    const isTitular = idx === 0;
    const id = onlyDigits(a.xrif_asegurado ?? a.identificacion)
      || (isTitular ? onlyDigits(src.identificacion) : '');
    const nedad = resolveNedadAsegurado(a)
      || (isTitular ? resolveNedadAsegurado(src) : null);
    return {
      cparen: Number(a.cparen ?? a.parentesco ?? (isTitular ? 1 : 0)) || (isTitular ? 1 : 0),
      xrif_asegurado: id,
      nedad_asegurado: nedad,
    };
  });
}

/**
 * Construye el payload de emisión de personas (CreateEmissionPersonDto).
 *
 * @param {object} state - wizardState (tomador, funeral, selectedPlan…).
 * @param {{ mprima:number, mprimaext:number, ptasa:number }} cotizacion
 * @param {{ plan?:string, frecuencia?:string, gestor?:string, internalPolicyId?:string,
 *   fechaEmision?:string }} [overrides]
 */
function buildEmissionPersonRequest(state, cotizacion, overrides = {}) {
  const tomador = state.tomador || {};
  const funeral = state.funeral || {};
  const asegurados = Array.isArray(funeral.asegurados) ? funeral.asegurados : [];

  // El titular es el primer asegurado (parentesco 1). Si no hay, usamos el tomador.
  const titular = asegurados[0] || {};

  const metadata = state.metadataCanal || {};
  const pjTomador = tomadorPJ(state);

  const cramo = resolvePersonasCramo({
    selectedPlan: state.selectedPlan,
    selectedProveedor: state.selectedProveedor,
    metadataCanal: metadata,
    cproducto: metadata.cproducto,
  });
  const productor = metadata.cproductor ? parseInt(metadata.cproductor, 10) : (parseInt(process.env.LAMUNDIAL_PRODUCTOR, 10) || 80080);
  const ctipocanal = metadata.ctipocanal !== undefined && String(metadata.ctipocanal).trim() !== ''
    ? metadata.ctipocanal
    : undefined;
  const cusuario = metadata.cusuario ? parseInt(metadata.cusuario, 10) : undefined;
  const ccanalalt = parseCanalAltOptional(metadata.ccanalalt_in ?? metadata.ccanalalt);
  const cscanalalt = parseCanalAltOptional(metadata.cscanalalt_in ?? metadata.cscanalalt);
  const cgestor = resolvePersonasGestor({ cgestor: overrides.gestor });
  const plan = overrides.plan || state.selectedPlan?.cplan || '';
  const frecuencia = overrides.frecuencia || funeral.frecuencia || 'M';
  const fecha_emision = overrides.fechaEmision || todayYmd();
  const internalId = overrides.internalPolicyId || genInternalPolicyId();

  // estado/ciudad: usa los códigos numéricos del selector (cestado/cciudad) si existen.
  const estado_tomador = tomador.cestado != null && tomador.cestado !== ''
    ? Number(tomador.cestado) : (tomador.estado || null);
  const ciudad_tomador = tomador.cciudad != null && tomador.cciudad !== ''
    ? Number(tomador.cciudad) : (tomador.ciudad || null);

  // Profesión / ocupación / actividad: el titular que es el mismo tomador hereda lo que le falte.
  const profTomador = profesionFields(tomador);
  const titularEsTomador = !titular.identificacion
    || digitsToNumber(titular.identificacion) === digitsToNumber(tomador.identificacion);
  const profTitularPropio = profesionFields(titular);
  const profTitular = titularEsTomador
    ? {
      cprofesion: profTitularPropio.cprofesion ?? profTomador.cprofesion,
      cocupacion: profTitularPropio.cocupacion ?? profTomador.cocupacion,
      cactividad: profTitularPropio.cactividad ?? profTomador.cactividad,
    }
    : profTitularPropio;

  const bfTomador = resolveBeneficiarioFinalTomador(state);
  const payload = {
    cramo,
    plan,
    fecha_emision,
    frecuencia,

    // Económicos (de la cotización): prima en USD, tasa Bs/USD.
    prima: Number(cotizacion.mprimaext ?? cotizacion.prima ?? 0),
    cmoneda: 'USD',
    tasa: cotizacion.ptasa != null ? Number(cotizacion.ptasa) : null,
    msumaaseg: state.selectedPlan?.sumaAsegurada != null
      ? Number(state.selectedPlan.sumaAsegurada) : null,

    // ── Tomador ──────────────────────────────────────────────────────────────
    // Persona jurídica (J/G/C): razón social, apellido vacío, sin sexo/estado civil, fnac = constitución o null.
    tipo_cedula_tomador: normalizeTipoCedula(tomador.tipoDoc, tomador.identificacion),
    rif_tomador: digitsToNumber(tomador.identificacion),
    // Pasaporte alfanumérico: maclient.cid completo ('P-EM2849387'); rif_* van solo con los dígitos.
    ...cidField('cid_tomador', tomador),
    nombre_tomador: pjTomador ? pjTomador.nombre : cleanString(tomador.nombre),
    apellido_tomador: pjTomador ? pjTomador.apellido : cleanString(tomador.apellido),
    sexo_tomador: pjTomador ? null : normalizeSexo(tomador.sexo),
    estado_civil_tomador: pjTomador ? null : normalizeEstadoCivil(tomador.estadoCivil),
    fnac_tomador: pjTomador ? pjTomador.fnac : normalizeDate(tomador.fechaNac),
    estado_tomador,
    ciudad_tomador,
    direccion_tomador: cleanString(tomador.direccion),
    telefono_tomador: cleanPhone(tomador.telefono),
    correo_tomador: cleanString(tomador.email),
    cprofesion_tomador: profTomador.cprofesion,
    cocupacion_tomador: profTomador.cocupacion,
    cactividad_tomador: profTomador.cactividad,

    // Beneficiario final (J): bloque anidado; lo valida nest-api (NEST_BF_JURIDICO).
    ...(bfTomador ? { beneficiario_final: bfTomador } : {}),

    // ── Titular (1er asegurado; si es nulo se pasa nulo para que BD lo asigne) ─
    tipo_cedula_titular: titular.tipoDoc ? normalizeTipoCedula(titular.tipoDoc, titular.identificacion) : null,
    rif_titular: titular.identificacion ? digitsToNumber(titular.identificacion) : null,
    ...cidField('cid_titular', titular),
    nombre_titular: titular.nombre ? cleanString(titular.nombre) : null,
    apellido_titular: titular.apellido ? cleanString(titular.apellido) : null,
    sexo_titular: titular.sexo ? normalizeSexo(titular.sexo) : null,
    estado_civil_titular: titular.estadoCivil
      ? normalizeEstadoCivil(titular.estadoCivil)
      : (pjTomador ? null : normalizeEstadoCivil(tomador.estadoCivil)),
    fnac_titular: titular.fechaNac ? normalizeDate(titular.fechaNac) : null,
    estado_titular: geoCode(titular, 'cestado', 'estado') ?? estado_tomador,
    ciudad_titular: geoCode(titular, 'cciudad', 'ciudad') ?? ciudad_tomador,
    direccion_titular: cleanString(titular.direccion) || cleanString(tomador.direccion),
    telefono_titular: cleanPhone(titular.telefono) || cleanPhone(tomador.telefono),
    correo_titular: cleanString(titular.email) || cleanString(tomador.email),
    cprofesion_titular: profTitular.cprofesion,
    cocupacion_titular: profTitular.cocupacion,
    cactividad_titular: profTitular.cactividad,

    // ── Declaraciones ──────────────────────────────────────────────────────────
    dec_persona_politica: tomador.personaPoliticamenteExpuesta === true ? 1 : 0,
    dec_term_y_cod: funeral.aceptaTerminos === false ? 0 : 1,
    dec_diagnos_enferm: funeral.diagnosticoEnfermedad === true ? 1 : 0,
    dec_descrip_enferm: cleanString(funeral.descripcionEnfermedad) || '',

    // ── Canal (mismo contrato SSO que RCV) ────────────────────────────────────
    productor,
    ...(cusuario !== undefined ? { cusuario } : {}),
    ...(ctipocanal !== undefined ? { ctipocanal } : {}),
    ccanalalt,
    cscanalalt,
    ...(cgestor ? { cgestor } : {}),

    // ── Asegurados (para el trigger de Sis2000) ─────────────────────────────────
    asegurados: asegurados.map((a, idx) => {
      const estadoAseg = geoCode(a, 'cestado', 'estado') ?? (idx === 0 ? estado_tomador : null);
      const ciudadAseg = geoCode(a, 'cciudad', 'ciudad') ?? (idx === 0 ? ciudad_tomador : null);
      return {
        icedula_asegurado: normalizeTipoCedula(a.tipoDoc, a.identificacion),
        xrif_asegurado: digitsToNumber(a.identificacion),
        xnombre_asegurado: cleanString(a.nombre),
        xapellido_asegurado: cleanString(a.apellido),
        fnac_asegurado: normalizeDate(a.fechaNac),
        isexo_asegurado: normalizeSexo(a.sexo),
        nparentesco_asegurado: Number(a.cparen ?? a.parentesco ?? (idx === 0 ? 1 : 0)) || 0,
        iestado_civil_asegurado: normalizeEstadoCivil(a.estadoCivil) || 'S',
        cestado: estadoAseg,
        cciudad: ciudadAseg,
        estado: estadoAseg,
        ciudad: ciudadAseg,
        direccion: cleanString(a.direccion) || (idx === 0 ? cleanString(tomador.direccion) : ''),
        telefono: cleanPhone(a.telefono) || (idx === 0 ? cleanPhone(tomador.telefono) : ''),
        email: cleanString(a.email) || (idx === 0 ? cleanString(tomador.email) : ''),
        peso: parseMetric(a.peso ?? a.npeso_asegurado),
        estatura: parseMetric(a.estatura ?? a.nestatura_asegurado),
        npeso_asegurado: parseMetric(a.peso ?? a.npeso_asegurado),
        nestatura_asegurado: parseMetric(a.estatura ?? a.nestatura_asegurado),
        ...(idx === 0 ? profTitular : profesionFields(a)),
      };
    }),

    // ── Beneficiarios (para el trigger de Sis2000) ──────────────────────────────
    // [benef-juridico 16-nov-2026] J/G/C: razón social, apellido vacío y sexo/fnac/estado civil en null.
    beneficiarios: (Array.isArray(funeral.beneficiarios) ? funeral.beneficiarios : []).map(b => {
      const pj = esTipoJuridico(b.tipoDoc);
      return {
        icedula_beneficiario: normalizeTipoCedula(b.tipoDoc, b.identificacion),
        xrif_beneficiario: digitsToNumber(b.identificacion),
        xnombre_beneficiario: cleanString(pj ? (b.nombre || b.razonSocial) : b.nombre),
        xapellido_beneficiario: pj ? '' : cleanString(b.apellido),
        fnac_beneficiario: pj ? null : normalizeDate(b.fechaNac),
        isexo_beneficiario: pj ? null : normalizeSexo(b.sexo),
        nparentesco_beneficiario: Number(b.cparen ?? b.parentesco) || 0,
        iestado_civil_beneficiario: pj ? null : (normalizeEstadoCivil(b.estadoCivil) || 'S'),
        xtelefono_beneficiario: cleanPhone(b.telefono),
        xcorreo_beneficiario: cleanString(b.email),
        pporce_beneficiario: Number(b.pporcen ?? b.pporce ?? b.pporce_beneficiario) || 0,
      };
    }),
  };

  // Beneficiario preferencial (Vida): aparte de los beneficiarios por fallecimiento; puede ser J/G/C.
  const beneficiarioPreferencial = buildBeneficiarioPreferencial(state);
  if (beneficiarioPreferencial) payload.beneficiario_preferencial = beneficiarioPreferencial;

  return {
    payload,
    metadata: {
      internalPolicyId: internalId,
      plan,
      aseguradosCount: payload.asegurados.length,
    },
  };
}

/**
 * Payload para paso 5 (speeValidatePersonGeneral) antes de emitir.
 * @param {object} state - wizardState.
 * @param {{ plan?:string, fechaEmision?:string }} [overrides]
 */
function buildValidateEmissionPersonRequest(state, overrides = {}) {
  const tomador = state.tomador || {};
  const funeral = state.funeral || {};
  const asegurados = Array.isArray(funeral.asegurados) ? funeral.asegurados : [];
  const titular = asegurados[0] || {};
  const metadata = state.metadataCanal || {};

  const cramo = resolvePersonasCramo({
    selectedPlan: state.selectedPlan,
    selectedProveedor: state.selectedProveedor,
    metadataCanal: metadata,
    cproducto: metadata.cproducto,
  });
  const plan = overrides.plan || state.selectedPlan?.cplan || '';
  const femision = overrides.fechaEmision || todayYmd();

  const rif_titular = titular.identificacion
    ? digitsToNumber(titular.identificacion)
    : digitsToNumber(tomador.identificacion);
  const fnac_titular = titular.fechaNac
    ? normalizeDate(titular.fechaNac)
    : normalizeDate(tomador.fechaNac);
  const pjTomador = tomadorPJ(state);

  return {
    cramo,
    plan,
    femision,
    rif_titular,
    fnac_titular,
    rif_tomador: digitsToNumber(tomador.identificacion),
    fnac_tomador: pjTomador ? pjTomador.fnac : normalizeDate(tomador.fechaNac),
    tipo_cedula_titular: titular.tipoDoc
      ? normalizeTipoCedula(titular.tipoDoc, titular.identificacion)
      : normalizeTipoCedula(tomador.tipoDoc, tomador.identificacion),
    tipo_cedula_tomador: normalizeTipoCedula(tomador.tipoDoc, tomador.identificacion),
    // nest-api revisa antes de pagar que el pasaporte no choque con otro cliente de Sis2000.
    ...cidField('cid_titular', titular.identificacion ? titular : tomador),
    ...cidField('cid_tomador', tomador),
    // Con nombre y apellido, nest-api reconoce a la misma persona ya registrada con E/V y no frena.
    nombre_titular: String((titular.identificacion ? titular : tomador).nombre || '').trim(),
    apellido_titular: String((titular.identificacion ? titular : tomador).apellido || '').trim(),
    nombre_tomador: String(tomador.nombre || '').trim(),
    apellido_tomador: String(tomador.apellido || '').trim(),
  };
}

/**
 * Construye el payload para registrar el proveedor en la póliza (RegisterPolicyProveedorDto)
 * vía POST /api/v1/partner/starter/proveedores/register-policy.
 *
 * @param {object} state - wizardState (selectedProveedor, metadataCanal, etc.)
 * @param {object} emitted - { cnpoliza, cnrecibo, ... }
 * @param {object} [cotizacion] - { mprima, mprimaext, ptasa }
 * @param {object} [overrides]
 * @returns {object|null}
 */
function buildRegisterPolicyProveedorRequest(state, emitted, overrides = {}) {
  const proveedor =
    state?.selectedProveedor ||
    (state?.proveedor
      ? {
          cci_rif: state.proveedor.cci_rif ?? state.proveedor.cproveedor,
          cclave_num: state.proveedor.cclave_num,
          itiposerv: state.proveedor.itiposerv,
          cplan: state.proveedor.cplan_proveedor || state.proveedor.cplan,
          cramo: state.proveedor.cramo_proveedor || state.proveedor.cramo,
        }
      : state?.cproveedor
        ? {
            cci_rif: state.cproveedor,
            cclave_num: state.cclave_num,
            itiposerv: state.itiposerv,
            cplan: state.cplan_proveedor,
            cramo: state.cramo_proveedor,
          }
        : null);

  if (!proveedor) return null;

  const poliza = overrides.poliza || emitted?.cnpoliza || emitted?.cpoliza || emitted?.number;
  if (!poliza) return null;

  const now = new Date();
  const nextYear = new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000);
  const metadata = state?.metadataCanal || {};

  const cciRifClean = Number(String(proveedor.cci_rif ?? state?.cproveedor ?? '').replace(/\D/g, ''));
  const claveNum = Number(proveedor.cclave_num ?? state?.cclave_num) || 0;
  const tipoServ = String(proveedor.itiposerv ?? state?.itiposerv ?? '').trim();
  const plan = overrides.plan || String(proveedor.cplan ?? state?.cplan_proveedor ?? state?.selectedPlan?.cplan ?? '').trim();
  const ramo = Number(proveedor.cramo ?? state?.cramo_proveedor ?? resolvePersonasCramo({
    selectedPlan: state?.selectedPlan,
    selectedProveedor: proveedor,
    metadataCanal: metadata,
    cproducto: metadata.cproducto,
  }));
  const usuario = metadata.cusuario ? parseInt(metadata.cusuario, 10) : 0;
  // Montos de la cotizacion autoritativa de la emision (overrides.cotizacion); si no viene, la del
  // state (quote), y por ultimo la raiz del state. Sin valores inventados: si falta, queda en 0 y
  // faltantesRegistroProveedor() impide escribir en adproveedor.
  const cot = overrides.cotizacion || state?.quote || state || {};
  const mcosto = Number(cot.mprima ?? 0);
  const mcostoext = Number(cot.mprimaext ?? 0);
  const ptasamon = Number(cot.ptasa ?? 0);

  const fdesde = overrides.fdesde || todayYmd();
  const fhasta = overrides.fhasta || nextYear.toISOString().slice(0, 10);

  return {
    cpoliza: poliza,
    cnpoliza: emitted?.cnpoliza,
    fanopol: now.getFullYear(),
    fmespol: now.getMonth() + 1,
    cramo: ramo,
    ccerti: 1,
    cplan: plan,
    u_version: 'A',
    fdesde,
    fhasta,
    cci_rif: cciRifClean,
    cclave_num: claveNum,
    itiposerv: tipoServ,
    mcosto,
    mcostoext,
    cmoneda: 'D',
    ptasamon,
    fingreso: now.toISOString(),
    cusuario: usuario,
  };
}

/**
 * Datos obligatorios para registrar el proveedor en adproveedor (Sis2000). Devuelve la lista de
 * faltantes; si no esta vacia, NO se registra (nunca se escriben ceros ni valores por defecto).
 */
function faltantesRegistroProveedor(payload) {
  if (!payload) return ['proveedor'];
  const faltan = [];
  if (!payload.cpoliza) faltan.push('poliza');
  if (!(payload.cci_rif > 0)) faltan.push('RIF del proveedor');
  if (!(payload.cclave_num > 0)) faltan.push('clave del proveedor');
  if (!payload.itiposerv) faltan.push('tipo de servicio');
  if (!payload.cplan) faltan.push('plan');
  if (!(payload.cramo > 0)) faltan.push('ramo');
  if (!(payload.cusuario > 0)) faltan.push('usuario (cusuario)');
  if (!(payload.mcosto > 0) || !(payload.mcostoext > 0)) faltan.push('prima');
  if (!(payload.ptasamon > 0)) faltan.push('tasa');
  return faltan;
}

/** { [key]: 'P-EM2849387' } si la persona trae pasaporte alfanumérico; {} si no. */
function cidField(key, persona) {
  const cid = cidSiPasaporteAlfanumerico(persona?.tipoDoc, persona?.identificacion);
  return cid ? { [key]: cid } : {};
}

/** Viajero: destino del viaje (códigos maestados/maciudades); solo si ambos son enteros positivos. iTop R-093924. */
function viajeroDestinoDesdeFuneral(funeral) {
  const estado = Number(funeral?.viajeEstadoDestino);
  const ciudad = Number(funeral?.viajeCiudadDestino);
  if (!Number.isInteger(estado) || estado <= 0 || !Number.isInteger(ciudad) || ciudad <= 0) return null;
  return { estado_destino: estado, ciudad_destino: ciudad };
}

module.exports = {
  viajeroDestinoDesdeFuneral,
  buildAseguradosForQuote,
  buildEmissionPersonRequest,
  resolvePersonasGestor,
  buildValidateEmissionPersonRequest,
  buildRegisterPolicyProveedorRequest,
  faltantesRegistroProveedor,
  validatePersonasIdentidades,
  buildBeneficiarioPreferencial,
  edadDesdeFecha,
  resolveNedadAsegurado,
  _internal: {
    onlyDigits,
    digitsToNumber,
    normalizeDate,
    normalizeTipoCedula,
    normalizeSexo,
    edadDesdeFecha,
    resolveNedadAsegurado,
    todayYmd,
    genInternalPolicyId,
  },
};
