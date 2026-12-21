/**
 * Beneficiario final (BF) de tomadores jurídicos J.
 *
 * Contrato único con nest-api (flag NEST_BF_JURIDICO): objeto anidado
 *   beneficiario_final = { tipo_cedula: 'V'|'E'|'J', rif (solo dígitos), nombre, segundo_nombre?,
 *                          apellido?, segundo_apellido?, fnac?: 'YYYY-MM-DD', sexo?: 'M'|'F', estado_civil? }
 * y, en RCV, beneficiario_final_titular (misma forma) si el titular es J distinto del tomador.
 *
 * Emisión NO valida ni decide: solo normaliza la forma y lo reenvía intacto. La validación
 * (obligatoriedad, mismo cliente, BF J sin su propio BF, etc.) es de nest-api, que responde 400
 * BENEFICIARIO_FINAL_REQUERIDO / BENEFICIARIO_FINAL_INVALIDO / BENEFICIARIO_FINAL_DISTINTO y el mensaje llega tal cual al usuario.
 * Nunca se usan claves planas *_beneficiario (son del beneficiario preferencial de RCV).
 */

const BF_MAX_NIVELES = 3;
const BF_ERROR_CODES = ['BENEFICIARIO_FINAL_REQUERIDO', 'BENEFICIARIO_FINAL_INVALIDO', 'BENEFICIARIO_FINAL_DISTINTO'];

function isBeneficiarioFinalCode(code) {
  return BF_ERROR_CODES.includes(String(code || ''));
}

function str(v) {
  if (v == null) return undefined;
  const s = String(v).trim();
  return s === '' ? undefined : s;
}

/**
 * Normaliza un bloque BF (acepta claves del contrato o las del wizard: tipoDoc, identificacion,
 * fechaNac, estadoCivil, segundoNombre, segundoApellido). Devuelve undefined si viene vacío.
 */
function normalizeBeneficiarioFinal(raw, nivel = 1) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const tipo = str(raw.tipo_cedula ?? raw.tipoDoc ?? raw.tipo)?.toUpperCase();
  const rif = str(raw.rif ?? raw.identificacion ?? raw.cedula)?.replace(/\D/g, '');
  const nombre = str(raw.nombre);
  const apellido = str(raw.apellido);
  const segundoNombre = str(raw.segundo_nombre ?? raw.segundoNombre);
  const segundoApellido = str(raw.segundo_apellido ?? raw.segundoApellido);
  const fnac = str(raw.fnac ?? raw.fechaNac);
  const sexo = str(raw.sexo)?.toUpperCase();
  const estadoCivil = str(raw.estado_civil ?? raw.estadoCivil)?.toUpperCase();
  // reemplazar solo viaja en el nivel 1 (el Formulario lo manda si el J ya tenía BF y cambió)
  const reemplazar = nivel === 1 && (raw.reemplazar === true || raw.reemplazar === 'true');
  // Cadena J→J→V: beneficiario_final anidado (hasta 3 niveles bajo el tomador). Solo se reenvía; nest-api valida.
  const anidado = nivel < BF_MAX_NIVELES
    ? normalizeBeneficiarioFinal(raw.beneficiario_final ?? raw.beneficiarioFinal, nivel + 1)
    : undefined;
  if (!tipo && !rif && !nombre && !apellido) return undefined; // bloque vacío: no se envía
  return {
    ...(tipo ? { tipo_cedula: tipo } : {}),
    ...(rif ? { rif } : {}),
    ...(nombre ? { nombre } : {}),
    ...(segundoNombre ? { segundo_nombre: segundoNombre } : {}),
    ...(apellido ? { apellido } : {}),
    ...(segundoApellido ? { segundo_apellido: segundoApellido } : {}),
    ...(fnac ? { fnac } : {}),
    ...(sexo ? { sexo } : {}),
    ...(estadoCivil ? { estado_civil: estadoCivil } : {}),
    ...(reemplazar ? { reemplazar: true } : {}),
    ...(anidado ? { beneficiario_final: anidado } : {}),
  };
}

/**
 * Lee del wizardState el BF del tomador. El Formulario lo deja en la raíz
 * (state.beneficiario_final); también se aceptan state.tomador.beneficiario_final y la variante
 * camelCase beneficiarioFinal.
 */
function resolveBeneficiarioFinalTomador(state = {}) {
  const t = state.tomador || {};
  return normalizeBeneficiarioFinal(
    state.beneficiario_final ?? state.beneficiarioFinal ?? t.beneficiario_final ?? t.beneficiarioFinal,
  );
}

/**
 * BF del titular J (RCV, titular distinto del tomador): state.beneficiario_final_titular,
 * state.tomador.beneficiario_final_titular o state.asegurado.beneficiario_final.
 */
function resolveBeneficiarioFinalTitular(state = {}) {
  const t = state.tomador || {};
  const a = state.asegurado || {};
  return normalizeBeneficiarioFinal(
    state.beneficiario_final_titular ?? state.beneficiarioFinalTitular
    ?? t.beneficiario_final_titular ?? t.beneficiarioFinalTitular
    ?? a.beneficiario_final ?? a.beneficiarioFinal,
  );
}

module.exports = {
  BF_ERROR_CODES,
  isBeneficiarioFinalCode,
  normalizeBeneficiarioFinal,
  resolveBeneficiarioFinalTomador,
  resolveBeneficiarioFinalTitular,
};
