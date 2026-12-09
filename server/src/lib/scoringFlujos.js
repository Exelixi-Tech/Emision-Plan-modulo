/**
 * Scoring del cuestionario en flujos que NO son de personas (RCV, cotización RCV, patrimoniales).
 * Solo aplica a productos configurados en el panel (healthProductoRamo, soloProducto). Sin preguntas
 * configuradas no hay nada que evaluar y el flujo sigue exactamente igual que antes.
 */
const { insuredKey } = require('./funeralHealthScoring');
const { computeInsuredAdjust } = require('./healthPremiumAdjust');

/** Ramo por defecto de cada flujo cuando el cliente no manda el del plan. */
const FLUJOS = {
  rcv: { cramo: 18, product: 'rcv', label: 'RCV' },
  'rcv-cotizacion': { cramo: 18, product: 'rcv-cotizacion', label: 'RCV (cotización)' },
  patrimoniales: { cramo: 28, product: 'patrimoniales', label: 'Patrimoniales' },
};

function flujoValido(flujo) {
  return Object.prototype.hasOwnProperty.call(FLUJOS, String(flujo ?? '')) ? FLUJOS[flujo] : null;
}

function cproductoNumerico(v) {
  return /^\d+$/.test(String(v ?? '').trim());
}

/**
 * Recargo del cuestionario sobre la prima de RCV/patrimoniales. APAGADO por defecto: el SP de emisión de
 * RCV recalcula la prima y solo acepta `@precargorcv` (recargo por sustancia); en patrimoniales no está
 * verificado que el SP respete la prima enviada. Ver documentación en la entrega.
 */
function recargoHabilitado(env = process.env) {
  return String(env.SCORING_RECARGO_NO_PERSONAS ?? '').trim().toLowerCase() === 'true';
}

/** Tomador y, si es otra persona, el asegurado (misma lista que arma el modal del frontend). */
function insuredsDelCuestionario(body) {
  const personas = [body.tomador && typeof body.tomador === 'object' ? body.tomador : {}];
  const aseg = body.asegurado && typeof body.asegurado === 'object' ? body.asegurado : null;
  if (body.sameInsured === false && aseg && String(aseg.identificacion ?? '').trim()) personas.push(aseg);
  return personas;
}

/** Respuestas de un asegurado dentro de `byInsured` (admite `{answers}` o el mapa directo). */
function respuestasDe(byInsured, key) {
  const packed = byInsured && typeof byInsured === 'object' ? byInsured[key] : null;
  if (!packed || typeof packed !== 'object') return {};
  return packed.answers && typeof packed.answers === 'object' ? packed.answers : packed;
}

function armarInsureds(personas, byInsured) {
  return personas.map((person, idx) => {
    const key = insuredKey(person, idx);
    const label = [person.nombre, person.apellido].filter(Boolean).join(' ').trim()
      || String(person.identificacion ?? '').trim() || `Asegurado ${idx + 1}`;
    return { key, label, person, answers: respuestasDe(byInsured, key) };
  });
}

/**
 * % de recargo neto que corresponde al cuestionario (máximo entre asegurados, sin descuentos: nunca
 * negativo). `entero` redondea hacia arriba (nest-api liga recargoRcv sin decimales en la cotización).
 */
function recargoPctDeRespuestas(questions, insureds, { entero = false } = {}) {
  let max = 0;
  for (const i of insureds || []) {
    const { netoPct } = computeInsuredAdjust(questions, i.answers || {});
    if (netoPct > max) max = netoPct;
  }
  const r = entero ? Math.ceil(max) : Math.round(max * 100) / 100;
  return Math.min(r, 99);
}

/**
 * Recargo a aplicar en cotización/emisión según `state.rcv.cuestionario` (o `state.cuestionario`).
 * Devuelve 0 si la bandera está apagada, no hay cuestionario completado o falla la consulta.
 * Recalcula con las preguntas del panel: el % nunca viene del cliente.
 */
async function recargoPctDelEstado(state, opts = {}) {
  if (!recargoHabilitado(opts.env)) return 0;
  const c = state?.rcv?.cuestionario ?? state?.cuestionario;
  if (!c || c.completado !== true || !cproductoNumerico(c.cproducto)) return 0;
  const resolve = opts.resolveQuestionsForPlan || require('../config/funeralHealthQuestions').resolveQuestionsForPlan;
  try {
    const { questions } = await resolve(String(c.cplan ?? ''), {
      empresaId: opts.empresaId,
      metadata: state.metadataCanal || {},
      cramo: Number(c.cramo) > 0 ? Number(c.cramo) : undefined,
      cproducto: String(c.cproducto),
      soloProducto: true,
    });
    if (!Array.isArray(questions) || !questions.length) return 0;
    const personas = insuredsDelCuestionario({
      tomador: state.tomador, asegurado: state.asegurado, sameInsured: state.sameInsured,
    });
    const insureds = armarInsureds(personas, c.healthAnswersByInsured);
    return recargoPctDeRespuestas(questions, insureds, { entero: opts.entero === true });
  } catch (err) {
    console.warn('[scoring-recargo] no se pudo calcular el recargo; se emite sin él:', err instanceof Error ? err.message : err);
    return 0;
  }
}

module.exports = {
  FLUJOS,
  flujoValido,
  cproductoNumerico,
  recargoHabilitado,
  insuredsDelCuestionario,
  armarInsureds,
  recargoPctDeRespuestas,
  recargoPctDelEstado,
};
