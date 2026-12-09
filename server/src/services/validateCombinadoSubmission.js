/**
 * Revalidación del lado del servidor para solicitudes de Combinado Familiar (producto 51 / ramo 51).
 *
 * Garantiza que tanto `selectedPlan` (`cplan`) como `cproveedor` / `selectedPlan.proveedor`
 * enviados desde el cliente pertenezcan legítimamente al producto 51 (ramo 51) y estén
 * habilitados en las fuentes autoritativas (Sis2000 / nest-api) antes de crear la solicitud.
 */
const personasClient = require('./personasClient');
const { getValrepProveedores } = require('./nestApiClient');
const { resolveEntityContext } = require('./canalClient');
const { catalogForProducto } = require('../config/healthQuestionsByRamo');

const COMBINADO_RAMO = 51;
const COMBINADO_CPRODUCTO_DEFAULT = '51';

function buildValidationError(code, message, httpStatus = 400) {
  const err = new Error(message);
  err.code = code;
  err.httpStatus = httpStatus;
  return err;
}

function normalizeCode(value) {
  return String(value ?? '').trim().toUpperCase();
}

function normalizeRifDigits(value) {
  return String(value ?? '').replace(/\D/g, '');
}

function sameProveedorId(a, b) {
  const sa = normalizeCode(a);
  const sb = normalizeCode(b);
  if (!sa || !sb) return false;
  if (sa === sb) return true;
  const da = normalizeRifDigits(sa);
  const db = normalizeRifDigits(sb);
  return Boolean(da && db && da === db);
}

function isRecordActive(item) {
  if (!item || typeof item !== 'object') return false;
  if (item.activo === false || item.enabled === false) return false;
  const status = String(item.istatus ?? item.estatus ?? item.status ?? '').trim().toUpperCase();
  if (status && ['I', 'N', '0', 'INACTIVO', 'DISABLED', 'BLOQUEADO'].includes(status)) {
    return false;
  }
  return true;
}

/**
 * Determina si una petición de `/funeral/submissions` corresponde a Combinado Familiar (51).
 * Prioriza el JWT verificado (`authMetadata`) sobre los valores declarados por el cliente.
 */
function isCombinadoSubmission({ authMetadata, metadata, body, selectedPlan, cramo }) {
  // 1. El JWT verificado manda: si declara producto o ramo, lo declarado por el cliente no cuenta.
  const authProd = String(authMetadata?.cproducto ?? '').trim();
  if (authProd) {
    return {
      isCombinado: catalogForProducto(authProd)?.kind === 'combinado',
      cproducto: authProd,
    };
  }

  const authRamo = Number(authMetadata?.cramo);
  if (authMetadata?.cramo != null && String(authMetadata.cramo).trim() !== '' && Number.isFinite(authRamo)) {
    return authRamo === COMBINADO_RAMO
      ? { isCombinado: true, cproducto: COMBINADO_CPRODUCTO_DEFAULT }
      : { isCombinado: false, cproducto: '' };
  }

  // 2. El JWT no declara producto ni ramo: se usa lo que declara el cliente. Un cproducto
  //    explícito manda sobre el ramo (otro producto con ramo 51 no es Combinado Familiar).
  const bodyProd = String(
    body?.cproducto ?? selectedPlan?.cproducto ?? metadata?.cproducto ?? '',
  ).trim();
  if (bodyProd) {
    return {
      isCombinado: catalogForProducto(bodyProd)?.kind === 'combinado',
      cproducto: bodyProd,
    };
  }

  const candidateRamo = Number(cramo ?? body?.cramo ?? selectedPlan?.cramo);
  if (Number.isFinite(candidateRamo) && candidateRamo === COMBINADO_RAMO) {
    return { isCombinado: true, cproducto: COMBINADO_CPRODUCTO_DEFAULT };
  }

  return { isCombinado: false, cproducto: '' };
}

/**
 * Revalida plan y proveedor de Combinado Familiar (producto 51 / ramo 51) contra las fuentes
 * autoritativas del servidor. Rechaza manipulación de plan, ramo, proveedor o atributos clave.
 *
 * @param {{
 *   cplan: string,
 *   selectedPlan?: object,
 *   cproveedor?: unknown,
 *   cramo?: unknown,
 *   authMetadata?: object,
 *   metadata?: object,
 *   body?: object,
 *   deps?: { getPlanesPer?: Function, getValrepProveedores?: Function }
 * }} input
 */
async function validateCombinadoSubmission(input) {
  const {
    cplan,
    selectedPlan = {},
    selectedProveedor = null,
    cproveedor,
    cramo,
    authMetadata = {},
    metadata = {},
    body = {},
    deps = {},
  } = input || {};

  const check = isCombinadoSubmission({ authMetadata, metadata, body, selectedPlan, cramo });
  if (!check.isCombinado) {
    return { validated: false };
  }

  const cleanCplan = String(cplan ?? '').trim();
  if (!cleanCplan) {
    throw buildValidationError(
      'INVALID_COMBINADO_PLAN',
      'Debe indicar un plan válido para Combinado Familiar (51).',
      400,
    );
  }

  // Si el cliente manipuló selectedPlan.cramo a otro ramo distinto de 51, rechazar.
  const clientPlanRamo = selectedPlan?.cramo != null && String(selectedPlan.cramo).trim() !== ''
    ? Number(selectedPlan.cramo)
    : null;
  if (clientPlanRamo != null && (!Number.isFinite(clientPlanRamo) || clientPlanRamo !== COMBINADO_RAMO)) {
    throw buildValidationError(
      'INVALID_COMBINADO_PLAN',
      `El ramo del plan (${selectedPlan.cramo}) no corresponde a Combinado Familiar (${COMBINADO_RAMO}).`,
      400,
    );
  }

  // Contexto de entidad: prioriza el JWT verificado sobre lo enviado por el cliente.
  const effectiveMeta = {
    ...(metadata && typeof metadata === 'object' ? metadata : {}),
    ...(authMetadata && typeof authMetadata === 'object' ? authMetadata : {}),
  };
  const rawEntity = resolveEntityContext(effectiveMeta);
  const sisOk =
    rawEntity &&
    (rawEntity.centidad === 'P' || rawEntity.centidad === 'C' || rawEntity.centidad === 'G');
  const entity = sisOk ? rawEntity : null;
  const centidad = entity?.centidad || effectiveMeta.centidad;
  const citem = entity?.citem || effectiveMeta.citem;
  const productorRaw = effectiveMeta.cproductor != null ? String(effectiveMeta.cproductor).trim() : '';
  const cproductor = productorRaw && productorRaw !== '80080' ? productorRaw : null;

  const getPlanesPerFn = deps.getPlanesPer || personasClient.getPlanesPer;
  const getProveedoresFn = deps.getValrepProveedores || getValrepProveedores;

  // 1. Revalidar plan contra el catálogo habilitado del producto 51 / ramo 51
  let planes = [];
  try {
    const res = await getPlanesPerFn({
      cramo: COMBINADO_RAMO,
      cproducto: check.cproducto || COMBINADO_CPRODUCTO_DEFAULT,
      centidad,
      citem,
      cproductor,
      cusuario: effectiveMeta.cusuario,
      cgestor_in: effectiveMeta.cgestor_in,
      cgestor: effectiveMeta.cgestor,
    });
    planes = Array.isArray(res?.planes) ? res.planes : Array.isArray(res) ? res : [];
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw buildValidationError(
      'COMBINADO_VALIDATION_UNAVAILABLE',
      `No se pudo verificar el plan de Combinado Familiar en el servidor: ${detail}`,
      502,
    );
  }

  const matchedPlan = planes.find(
    (p) => normalizeCode(p?.cplan) === normalizeCode(cleanCplan) && isRecordActive(p),
  );
  if (!matchedPlan) {
    throw buildValidationError(
      'INVALID_COMBINADO_PLAN',
      `El plan "${cleanCplan}" no pertenece al producto Combinado Familiar (${COMBINADO_RAMO}) o no está habilitado.`,
      400,
    );
  }

  const planRamo = matchedPlan.cramo != null ? Number(matchedPlan.cramo) : COMBINADO_RAMO;
  if (!Number.isFinite(planRamo) || planRamo !== COMBINADO_RAMO) {
    throw buildValidationError(
      'INVALID_COMBINADO_PLAN',
      `El plan "${cleanCplan}" corresponde al ramo ${matchedPlan.cramo}, no a Combinado Familiar (${COMBINADO_RAMO}).`,
      400,
    );
  }

  // 2. Revalidar proveedor contra la lista autoritativa para ese plan + ramo 51
  const planProvObj =
    selectedPlan?.proveedor && typeof selectedPlan.proveedor === 'object'
      ? selectedPlan.proveedor
      : null;
  const directProvObj =
    selectedProveedor && typeof selectedProveedor === 'object'
      ? selectedProveedor
      : null;
  const clientProvObj = directProvObj || planProvObj;
  const rawProvId =
    cproveedor ??
    directProvObj?.cci_rif ??
    directProvObj?.cproveedor ??
    planProvObj?.cci_rif ??
    planProvObj?.cproveedor ??
    '';
  if (!String(rawProvId ?? '').trim()) {
    throw buildValidationError(
      'MISSING_COMBINADO_PROVEEDOR',
      'Debe seleccionar un proveedor de servicio habilitado para Combinado Familiar.',
      400,
    );
  }
  // Si vienen múltiples fuentes de proveedor (cproveedor, selectedProveedor, selectedPlan.proveedor), deben coincidir.
  const allProvIds = [
    cproveedor,
    directProvObj?.cci_rif ?? directProvObj?.cproveedor,
    planProvObj?.cci_rif ?? planProvObj?.cproveedor,
  ].filter((v) => v != null && String(v).trim() !== '');
  for (let i = 1; i < allProvIds.length; i += 1) {
    if (!sameProveedorId(allProvIds[0], allProvIds[i])) {
      throw buildValidationError(
        'INVALID_COMBINADO_PROVEEDOR',
        'El proveedor indicado no coincide con el proveedor asociado al plan.',
        400,
      );
    }
  }

  let proveedores = [];
  try {
    const res = await getProveedoresFn({
      cplan: String(matchedPlan.cplan || cleanCplan).trim(),
      cramo: COMBINADO_RAMO,
      centidad: centidad || undefined,
      citem: citem || undefined,
    });
    proveedores = Array.isArray(res) ? res : [];
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw buildValidationError(
      'COMBINADO_VALIDATION_UNAVAILABLE',
      `No se pudo verificar el proveedor de servicio en el servidor: ${detail}`,
      502,
    );
  }

  const matchedProveedor = proveedores.find(
    (p) => sameProveedorId(p?.cci_rif, rawProvId) && isRecordActive(p),
  );
  if (!matchedProveedor) {
    throw buildValidationError(
      'INVALID_COMBINADO_PROVEEDOR',
      `El proveedor "${String(rawProvId).trim()}" no está habilitado para el plan "${cleanCplan}" (ramo ${COMBINADO_RAMO}).`,
      400,
    );
  }

  // Si el cliente envió cclave_num o itiposerv dentro de selectedPlan.proveedor, confirmar que no fueron manipulados.
  if (
    clientProvObj?.cclave_num != null &&
    matchedProveedor.cclave_num != null &&
    Number(clientProvObj.cclave_num) !== Number(matchedProveedor.cclave_num)
  ) {
    throw buildValidationError(
      'INVALID_COMBINADO_PROVEEDOR',
      'La clave del proveedor no coincide con el catálogo autorizado para el plan.',
      400,
    );
  }
  if (
    clientProvObj?.itiposerv != null &&
    String(clientProvObj.itiposerv).trim() !== '' &&
    matchedProveedor.itiposerv != null &&
    String(matchedProveedor.itiposerv).trim() !== '' &&
    normalizeCode(clientProvObj.itiposerv) !== normalizeCode(matchedProveedor.itiposerv)
  ) {
    throw buildValidationError(
      'INVALID_COMBINADO_PROVEEDOR',
      'El tipo de servicio del proveedor no coincide con el catálogo autorizado.',
      400,
    );
  }

  const authorizedProveedor = {
    ...matchedProveedor,
    cplan: matchedProveedor.cplan || String(matchedPlan.cplan || cleanCplan).trim(),
    cramo: COMBINADO_RAMO,
  };

  return {
    validated: true,
    cramo: COMBINADO_RAMO,
    cproducto: check.cproducto || COMBINADO_CPRODUCTO_DEFAULT,
    authorizedPlan: matchedPlan,
    authorizedProveedor,
  };
}

/**
 * Helper reutilizable para endpoints que reciben `state` del wizard
 * (`POST /api/personas/validacion` y `POST /api/personas/emision`), asegurando que el flujo
 * sin cuestionario (`advanceSinCuestionario`) y la emisión directa pasen exactamente por la
 * misma revalidación de Combinado Familiar (producto/ramo 51) que `/api/funeral/submissions`.
 *
 * @param {{
 *   state?: object,
 *   plan?: string,
 *   cramo?: unknown,
 *   authMetadata?: object,
 *   deps?: { getPlanesPer?: Function, getValrepProveedores?: Function }
 * }} params
 */
async function validateCombinadoFromWizardState({
  state,
  plan,
  cramo,
  authMetadata = {},
  deps = {},
}) {
  const safeState = state && typeof state === 'object' ? state : {};
  const selectedPlan =
    safeState.selectedPlan && typeof safeState.selectedPlan === 'object'
      ? safeState.selectedPlan
      : {};
  const selectedProveedor =
    safeState.selectedProveedor && typeof safeState.selectedProveedor === 'object'
      ? safeState.selectedProveedor
      : safeState.proveedor && typeof safeState.proveedor === 'object'
        ? safeState.proveedor
        : null;
  const metadata =
    safeState.metadataCanal && typeof safeState.metadataCanal === 'object'
      ? safeState.metadataCanal
      : {};
  const cplan = String(plan ?? selectedPlan.cplan ?? '').trim();

  return validateCombinadoSubmission({
    cplan,
    selectedPlan,
    selectedProveedor,
    cproveedor: safeState.cproveedor,
    cramo: cramo ?? metadata.cramo ?? selectedPlan.cramo,
    authMetadata: authMetadata && typeof authMetadata === 'object' ? authMetadata : {},
    metadata,
    body: {
      cproducto: metadata.cproducto ?? selectedPlan.cproducto,
      cramo: cramo ?? metadata.cramo ?? selectedPlan.cramo,
      cproveedor: safeState.cproveedor,
    },
    deps,
  });
}

module.exports = {
  COMBINADO_RAMO,
  isCombinadoSubmission,
  validateCombinadoSubmission,
  validateCombinadoFromWizardState,
};
