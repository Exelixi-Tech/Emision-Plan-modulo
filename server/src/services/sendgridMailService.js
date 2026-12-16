/**
 * Servicio de envío de correos transaccionales vía @sendgrid/mail
 * para el flujo de emisión con enlace de pago diferido.
 *
 * Usa Dynamic Templates de SendGrid configuradas por variables de entorno:
 *   - SENDGRID_API_KEY
 *   - SENDGRID_FROM_EMAIL (default info@lamundialdeseguros.com)
 *   - SENDGRID_FROM_NAME  (default La Mundial de Seguros)
 *   - SENDGRID_TEMPLATE_CUOTA_PENDIENTE_ID (fallback SENDGRID_TEMPLATE_1_ID)
 *   - SENDGRID_TEMPLATE_PAGO_RECIBIDO_ID   (fallback SENDGRID_TEMPLATE_2_ID)
 *   - MAIL_REDIRECT (opcional QA: redirige todos los correos a esta cuenta)
 */
const sgMail = require('@sendgrid/mail');
const { descargarAnexosPdf } = require('./anexosCorreo');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
let _configuredApiKey = '';

function getDefaultMailClient() {
  return sgMail;
}

/** Normaliza y valida un correo electrónico; devuelve '' si es inválido. */
function normalizeEmail(raw) {
  const clean = String(raw ?? '').trim().toLowerCase();
  if (!clean || clean.length > 200) return '';
  return EMAIL_RE.test(clean) ? clean : '';
}

/** Obtiene el correo del asegurado titular con fallback al tomador. */
function resolveInsuredEmailFromState(state = {}, flow = 'rcv') {
  const s = state && typeof state === 'object' ? state : {};
  const f = String(flow || 'rcv').trim().toLowerCase();
  if (f === 'personas' || f === 'proveedor' || f === 'funerario') {
    const asegurados = Array.isArray(s.funeral?.asegurados) ? s.funeral.asegurados : [];
    const titular = asegurados.find((p) => String(p?.parentesco) === '1') || asegurados[0];
    const candidate =
      titular?.email
      || (s.sameInsured === false ? s.asegurado?.email : '')
      || s.tomador?.email
      || '';
    return String(candidate || '').trim();
  }
  const person = s.sameInsured === false && s.asegurado ? s.asegurado : s.tomador;
  const candidate = person?.email || s.tomador?.email || '';
  return String(candidate || '').trim();
}

function formatUsdForEmail(amountUsd) {
  const n = Number(amountUsd);
  if (!Number.isFinite(n) || n < 0) return '0,00';
  return n.toFixed(2).replace('.', ',');
}

function formatBsForEmail(amountVes) {
  const n = Number(amountVes);
  if (!Number.isFinite(n) || n <= 0) return '';
  const [intPart, decPart] = n.toFixed(2).split('.');
  const withThousands = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${withThousands},${decPart}`;
}

function formatDateDMY(input) {
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (/^\d{2}\/\d{2}\/\d{4}$/.test(trimmed)) return trimmed;
    const iso = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (iso) return `${iso[3]}/${iso[2]}/${iso[1]}`;
  }
  const candidate = input ? new Date(input) : new Date();
  const date = Number.isNaN(candidate.getTime()) ? new Date() : candidate;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Caracas',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).formatToParts(date);
  const byType = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${byType.day}/${byType.month}/${byType.year}`;
}

function resolveTemplateId(kind) {
  if (kind === 'cuota_pendiente') {
    return String(
      process.env.SENDGRID_TEMPLATE_CUOTA_PENDIENTE_ID
      || process.env.SENDGRID_TEMPLATE_1_ID
      || '',
    ).trim();
  }
  if (kind === 'pago_recibido') {
    return String(
      process.env.SENDGRID_TEMPLATE_PAGO_RECIBIDO_ID
      || process.env.SENDGRID_TEMPLATE_2_ID
      || '',
    ).trim();
  }
  return '';
}

function resolveFromSender() {
  const email = normalizeEmail(process.env.SENDGRID_FROM_EMAIL) || 'info@lamundialdeseguros.com';
  const name = String(process.env.SENDGRID_FROM_NAME || 'La Mundial de Seguros').trim() || 'La Mundial de Seguros';
  return { email, name };
}

async function sendDynamicTemplate({
  toEmail,
  templateId,
  dynamicTemplateData = {},
  attachments = [],
  mailClient,
}) {
  const cleanTo = normalizeEmail(toEmail);
  if (!cleanTo) {
    return {
      sent: false,
      to: null,
      skipped: true,
      error: 'Correo electrónico del asegurado inválido o vacío.',
    };
  }

  const apiKey = String(process.env.SENDGRID_API_KEY || '').trim();
  if (!apiKey) {
    return {
      sent: false,
      to: cleanTo,
      error: 'SENDGRID_API_KEY no configurada en el servidor.',
    };
  }

  const cleanTemplateId = String(templateId || '').trim();
  if (!cleanTemplateId) {
    return {
      sent: false,
      to: cleanTo,
      error: 'ID de plantilla de SendGrid no configurado en el servidor.',
    };
  }

  const redirect = normalizeEmail(process.env.MAIL_REDIRECT);
  const effectiveTo = redirect || cleanTo;
  const redirected = Boolean(redirect && redirect !== cleanTo);

  const templateData = { ...dynamicTemplateData };
  if (redirected && typeof templateData.subject === 'string' && templateData.subject.trim()) {
    templateData.subject = `${templateData.subject.trim()} [QA -> ${cleanTo}]`;
  }

  const client = mailClient || getDefaultMailClient();
  if (typeof client.setApiKey === 'function' && _configuredApiKey !== apiKey) {
    client.setApiKey(apiKey);
    _configuredApiKey = apiKey;
  }

  try {
    const response = await client.send({
      to: effectiveTo,
      from: resolveFromSender(),
      templateId: cleanTemplateId,
      dynamicTemplateData: templateData,
      ...(Array.isArray(attachments) && attachments.length ? { attachments } : {}),
    });
    const first = Array.isArray(response) ? response[0] : response;
    const messageId = first?.headers?.['x-message-id'] || first?.headers?.['X-Message-Id'] || null;
    return {
      sent: true,
      to: effectiveTo,
      ...(redirected ? { originalTo: cleanTo, redirected: true } : {}),
      ...(messageId ? { messageId } : {}),
    };
  } catch (err) {
    const sgDetail = err?.response?.body?.errors?.[0]?.message;
    return {
      sent: false,
      to: effectiveTo,
      ...(redirected ? { originalTo: cleanTo, redirected: true } : {}),
      error: String(sgDetail || err?.message || 'Error enviando correo con SendGrid.'),
    };
  }
}

/** Envía correo de enlace pendiente (Template 1) usando SendGrid Dynamic Template. */
async function sendCuotaPendienteEmail({
  toEmail,
  insuredName,
  cnpoliza,
  cnrecibo = '',
  planName = '',
  subtitle = '',
  fraccionado = false,
  amountUsd,
  amountVes,
  dueDate,
  checkoutUrl,
  mailClient,
} = {}) {
  const cleanUrl = String(checkoutUrl || '').trim();
  if (!cleanUrl) {
    return {
      sent: false,
      to: normalizeEmail(toEmail) || null,
      error: 'El enlace de pago no está disponible para enviarlo por correo.',
    };
  }

  const polizaLabel = String(cnpoliza || 'N/A').trim() || 'N/A';
  const montoBs = formatBsForEmail(amountVes);

  return sendDynamicTemplate({
    toEmail,
    templateId: resolveTemplateId('cuota_pendiente'),
    mailClient,
    dynamicTemplateData: {
      subject: `Enlace de pago pendiente — Póliza ${polizaLabel}`,
      subtitulo: 'Enlace de pago de póliza emitida',
      destinatario: String(insuredName || 'Cliente').trim() || 'Cliente',
      poliza: polizaLabel,
      ...(cnrecibo ? { recibo: String(cnrecibo).trim() } : {}),
      ...(planName ? { planNombre: String(planName).trim() } : {}),
      ...(subtitle ? { detalleCuota: String(subtitle).trim() } : {}),
      esFraccionado: Boolean(fraccionado),
      montoUsd: formatUsdForEmail(amountUsd),
      ...(montoBs ? { montoBs } : {}),
      vencimiento: formatDateDMY(dueDate),
      urlPago: cleanUrl,
      aviso: 'Por seguridad, este enlace de pago tiene una vigencia aproximada de 1 hora. Si expira, solicite a su productor un enlace nuevo.',
    },
  });
}

/**
 * Envía correo de pago recibido y documentos oficiales (Template 2) usando SendGrid.
 * Anexos del plan (iTop R-095690): van como PDF adjunto y como `anexos`/`urlAnexo` en la plantilla.
 */
async function sendPagoRecibidoEmail({
  toEmail,
  insuredName,
  cnrecibo,
  cnpoliza,
  amountUsd,
  amountVes,
  paidDate,
  reference = '',
  urlpoliza = '',
  urlIngresoCaja = '',
  urlAnexos = [],
  descargarAnexos = descargarAnexosPdf,
  mailClient,
} = {}) {
  const polizaLabel = String(cnpoliza || 'N/A').trim() || 'N/A';
  let anexos = [];
  let adjuntos = [];
  if (Array.isArray(urlAnexos) && urlAnexos.length) {
    try {
      ({ anexos = [], adjuntos = [] } = (await descargarAnexos(urlAnexos, { cnpoliza: polizaLabel })) || {});
    } catch (err) {
      console.warn(`[sendgrid] anexos de la póliza ${polizaLabel} no adjuntados: ${err?.message || err}`);
    }
  }
  const reciboLabel = String(cnrecibo || 'N/A').trim() || 'N/A';
  const montoBs = formatBsForEmail(amountVes);
  const cleanPolizaUrl = String(urlpoliza || '').trim();
  const cleanCajaUrl = String(urlIngresoCaja || '').trim();
  const cleanRef = String(reference || '').trim();

  return sendDynamicTemplate({
    toEmail,
    templateId: resolveTemplateId('pago_recibido'),
    attachments: adjuntos,
    mailClient,
    dynamicTemplateData: {
      subject: `Pago confirmado — Póliza ${polizaLabel} · Recibo ${reciboLabel}`,
      subtitulo: 'Confirmación de pago y documentos de póliza',
      destinatario: String(insuredName || 'Cliente').trim() || 'Cliente',
      poliza: polizaLabel,
      recibo: reciboLabel,
      ...(cleanRef ? { referencia: cleanRef } : {}),
      montoUsd: formatUsdForEmail(amountUsd),
      ...(montoBs ? { montoBs } : {}),
      fecha: formatDateDMY(paidDate),
      ...(cleanPolizaUrl ? { urlPoliza: cleanPolizaUrl } : {}),
      ...(cleanCajaUrl ? { urlIngresoCaja: cleanCajaUrl } : {}),
      ...(anexos.length
        ? {
          anexos: anexos.map((a) => ({ titulo: a.titulo || 'Anexo del plan', url: a.url })),
          urlAnexo: anexos[0].url,
        }
        : {}),
      aviso: 'Conserve este comprobante junto con el cuadro de póliza y su ingreso de caja para futuras consultas.',
    },
  });
}

module.exports = {
  normalizeEmail,
  resolveInsuredEmailFromState,
  formatUsdForEmail,
  formatBsForEmail,
  resolveTemplateId,
  resolveFromSender,
  sendDynamicTemplate,
  sendCuotaPendienteEmail,
  sendPagoRecibidoEmail,
};
