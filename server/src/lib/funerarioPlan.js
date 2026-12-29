/**
 * Planes del producto que trae el SSO (valrep/planes/producto).
 * El código lo devuelve Sis2000: numérico o alfanumérico.
 */

/**
 * @param {string} cplan
 * @returns {boolean}
 */
function isFunerarioCplan(cplan) {
  return String(cplan || '').trim().length > 0;
}

/**
 * Acepta el plan que devolvió el producto del SSO. No lo recorta a una lista fija.
 * @param {string} cplan
 * @returns {boolean}
 */
function isPersonasCplan(cplan) {
  return String(cplan || '').trim().length > 0;
}

/**
 * Ramo Sis2000 para cotizar/emitir (producto 57 → 45; si no, plan o metadata SSO).
 * Combinado Familiar: opts.selectedProveedor.cramo (solo llega con proveedor) va despues del plan;
 * el resto de productos de personas resuelve igual que antes.
 * @param {{ selectedPlan?: { cramo?: number }, metadataCanal?: object, bodyCramo?: unknown, cproducto?: string }} [opts]
 * @returns {number}
 */
function resolvePersonasCramo(opts = {}) {
  const meta = opts.metadataCanal && typeof opts.metadataCanal === 'object' ? opts.metadataCanal : {};
  const selectedPlan = opts.selectedPlan;
  const fromPlan = selectedPlan?.cramo != null ? Number(selectedPlan.cramo) : NaN;
  if (Number.isFinite(fromPlan) && fromPlan > 0) return fromPlan;

  const fromProveedor = opts.selectedProveedor?.cramo != null ? Number(opts.selectedProveedor.cramo) : NaN;
  if (Number.isFinite(fromProveedor) && fromProveedor > 0) return fromProveedor;

  const prod = String(
    opts.cproducto ?? meta.cproducto ?? process.env.LAMUNDIAL_PRODUCTO_FUNERARIO ?? '57',
  ).trim();
  if (prod === '57') return 45;

  if (meta.cramo != null && String(meta.cramo).trim() !== '') {
    const m = parseInt(String(meta.cramo), 10);
    if (Number.isFinite(m) && m > 0) return m;
  }

  if (opts.bodyCramo != null && String(opts.bodyCramo).trim() !== '') {
    const b = parseInt(String(opts.bodyCramo), 10);
    if (Number.isFinite(b) && b > 0) return b;
  }

  return parseInt(process.env.LAMUNDIAL_RAMO_PERSON, 10) || 9;
}

/** Viajero Local (producto 26) se emite solo con planes del ramo 25, nunca del 5. */
function isRamo5DeViajeroLocal(cproducto, cramo) {
  return String(cproducto ?? '').trim() === '26' && Number(cramo) === 5;
}

module.exports = { isFunerarioCplan, isPersonasCplan, resolvePersonasCramo, isRamo5DeViajeroLocal };
