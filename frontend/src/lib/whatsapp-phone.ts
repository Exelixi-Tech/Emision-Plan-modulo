/**
 * Normaliza un número telefónico de Venezuela / internacional al formato requerido por WhatsApp
 * (ej. "0424-1234567" -> "584241234567"). Devuelve '' si es inválido.
 */
export function normalizeWhatsappPhone(raw: string | null | undefined): string {
  let digits = String(raw ?? '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('00') && digits.length >= 13) {
    digits = digits.slice(2);
  }
  if (digits.startsWith('580') && digits.length === 13) {
    digits = `58${digits.slice(3)}`;
  } else if (digits.startsWith('0') && digits.length === 11) {
    digits = `58${digits.slice(1)}`;
  } else if (digits.length === 10 && /^[24]\d{9}$/.test(digits)) {
    digits = `58${digits}`;
  }

  if (digits.startsWith('58')) {
    return /^58[24]\d{9}$/.test(digits) ? digits : '';
  }
  return /^\d{11,15}$/.test(digits) ? digits : '';
}

export function formatWhatsappPhoneDisplay(raw: string | null | undefined): string {
  const digits = normalizeWhatsappPhone(raw) || String(raw ?? '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('58') && digits.length === 12) {
    return `+58 ${digits.slice(2, 5)}-${digits.slice(5)}`;
  }
  return `+${digits}`;
}

interface PersonLike {
  nombre?: string;
  apellido?: string;
  telefono?: string;
  parentesco?: string | number;
}

export function resolveInsuredContactForWhatsapp(
  state: Record<string, unknown>,
  flow: string,
): { phone: string; insuredName: string } {
  const f = String(flow || 'rcv').trim().toLowerCase();
  const tomador = (state.tomador as PersonLike | undefined) || {};
  const asegurado = (state.asegurado as PersonLike | undefined) || {};
  const sameInsured = state.sameInsured !== false;

  const fullName = (p: PersonLike) =>
    [p.nombre, p.apellido].filter((x) => typeof x === 'string' && x.trim()).join(' ').trim();

  if (f === 'personas' || f === 'proveedor' || f === 'funerario') {
    const funeral = (state.funeral as { asegurados?: PersonLike[] } | undefined) || {};
    const list = Array.isArray(funeral.asegurados) ? funeral.asegurados : [];
    const titular = list.find((p) => String(p?.parentesco ?? '') === '1') || list[0];
    const phone = String(
      titular?.telefono
      || (!sameInsured ? asegurado.telefono : '')
      || tomador.telefono
      || '',
    ).trim();
    const insuredName = (titular && fullName(titular)) || (!sameInsured && fullName(asegurado)) || fullName(tomador);
    return { phone, insuredName };
  }

  const primary = !sameInsured && (asegurado.telefono || fullName(asegurado)) ? asegurado : tomador;
  const phone = String(primary.telefono || tomador.telefono || '').trim();
  const insuredName = fullName(primary) || fullName(tomador);
  return { phone, insuredName };
}
