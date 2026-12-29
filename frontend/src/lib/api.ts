import axios, { AxiosError } from 'axios';
import type { CanalVisibility } from './canal-visibility';
import type { DocType, OcrResult, DocumentFile, PolicyCoverageLine } from '../types';
import type { ProveedorItem, AnexoPlanDoc } from '../types';
import { moduleApiBase } from './app-base';
import { attachNexusTokenAxios, decodeNexusTokenMetadata, getNexusToken } from './nexus-token-client';
import { useWizardStore } from '../store/wizardStore';
import { readTarjetaMetadataCanal, shouldUseTarjetaPublicApi } from './rcv-tarjeta-flow';
import {
  composeGestorCsubitem,
  normalizeCentidad,
  readMarketplaceActorSnapshot,
  resolveGestorForQuery,
} from './sso-metadata';

export const api = axios.create({ baseURL: moduleApiBase() });

const NEXUS_TOKEN_KEY = 'nexus_access_token_emision';
attachNexusTokenAxios(api, NEXUS_TOKEN_KEY);

function scrubActorMetaForExclusion(meta: Record<string, unknown>): Record<string, unknown> {
  const out = { ...meta };
  const composed = composeGestorCsubitem(out);
  if (composed) {
    out.cgestor = composed;
    out.csubitem = composed;
    return out;
  }
  delete out.csubitem;
  delete out.cgestor;
  delete out.cgestor_in;
  return out;
}

function appendGestorExclusionQuery(qs: URLSearchParams, meta: Record<string, unknown>): void {
  const actor = scrubActorMetaForExclusion(meta);
  const csubitem = composeGestorCsubitem(actor);
  if (!csubitem) return;

  qs.set('csubitem', csubitem);
  qs.set('cgestor', csubitem);
}

/** centidad/citem del JWT SSO, snapshot bridge o metadataCanal (flujo tarjeta). */
function appendCanalEntityQuery(qs: URLSearchParams): boolean {
  const storeMeta = (
    useWizardStore.getState().metadataCanal as Record<string, unknown> | null
  ) ?? {};
  const tarjetaMeta = shouldUseTarjetaPublicApi() ? readTarjetaMetadataCanal() : null;
  const token = getNexusToken(NEXUS_TOKEN_KEY);
  const tokenMeta = token ? decodeNexusTokenMetadata(token) : null;

  const snapshot = readMarketplaceActorSnapshot();
  const meta: Record<string, unknown> = {
    ...snapshot,
    ...(tarjetaMeta || {}),
    ...(tokenMeta || {}),
    ...storeMeta,
  };
  const gestorHint = resolveGestorForQuery({
    ...snapshot,
    ...(tokenMeta || {}),
    ...storeMeta,
  });
  if (gestorHint) meta.cgestor = gestorHint;

  const centidad = normalizeCentidad(meta);
  const citemRaw = meta.citem
    ?? (centidad === 'P' ? meta.cproductor : null)
    ?? (centidad === 'C' ? (meta.ccanalalt_in ?? meta.ccanalalt) : null);
  const citem = citemRaw != null && citemRaw !== '' ? String(citemRaw).trim() : '';

  if (centidad) qs.set('centidad', centidad);
  if (citem) qs.set('citem', citem);
  if (meta.cproducto != null) qs.set('cproducto', String(meta.cproducto));
  if (meta.cramo != null) qs.set('cramo', String(meta.cramo));
  appendGestorExclusionQuery(qs, meta);

  if (centidad && citem) return true;

  if (meta.cproductor != null && String(meta.cproductor).trim() !== '') {
    if (!centidad) qs.set('centidad', 'P');
    if (!citem) qs.set('citem', String(meta.cproductor).trim());
    return true;
  }

  return Boolean(resolveGestorForQuery(meta));
}

const FUNERAL_CANAL_QUERY_KEYS = [
  'centidad',
  'citem',
  'cgestor',
  'cgestor_in',
  'cproducto',
  'cproductor',
  'cusuario',
  'ccanalalt',
  'ccanalalt_in',
  'cscanalalt',
  'cscanalalt_in',
] as const;

/** Canal SSO del wizard funerario/vida/AP (JWT + sid + snapshot), sin pisar RCV. */
function appendFuneralCanalQuery(qs: URLSearchParams, cproductoOverride?: string): boolean {
  const token = getNexusToken(NEXUS_TOKEN_KEY);
  const tokenMeta = token ? decodeNexusTokenMetadata(token) : null;
  const storeMeta = (useWizardStore.getState().metadataCanal as Record<string, unknown> | null) ?? {};
  const meta: Record<string, unknown> = {
    ...readMarketplaceActorSnapshot(),
    ...(tokenMeta || {}),
    ...storeMeta,
  };

  for (const key of FUNERAL_CANAL_QUERY_KEYS) {
    if (meta[key] != null && String(meta[key]).trim() !== '') {
      qs.set(key, String(meta[key]).trim());
    }
  }

  const centidad = meta.centidad != null ? String(meta.centidad).trim().toUpperCase() : '';
  const citemRaw = meta.citem
    ?? (centidad === 'P' ? meta.cproductor : null)
    ?? (centidad === 'C' ? (meta.ccanalalt_in ?? meta.ccanalalt) : null);
  const citem = citemRaw != null && String(citemRaw).trim() !== '' ? String(citemRaw).trim() : '';
  if (centidad && !qs.get('centidad')) qs.set('centidad', centidad);
  if (citem && !qs.get('citem')) qs.set('citem', citem);
  if (!qs.get('centidad') && meta.cproductor != null && String(meta.cproductor).trim() !== '') {
    qs.set('centidad', 'P');
  }
  if (!qs.get('citem') && meta.cproductor != null && String(meta.cproductor).trim() !== '') {
    qs.set('citem', String(meta.cproductor).trim());
  }
  if (meta.cramo != null && String(meta.cramo).trim() !== '') {
    qs.set('cramo', String(meta.cramo).trim());
  }
  // El producto del SSO manda. El argumento solo cubre si el token no trae cproducto.
  const fromSso = qs.get('cproducto');
  const effectiveCproducto = (fromSso && fromSso.trim() !== '')
    ? fromSso.trim()
    : (cproductoOverride || '57');
  qs.set('cproducto', effectiveCproducto);
  // Para funerario (57) el SP usa ramo 45 internamente
  if (effectiveCproducto === '57') qs.set('cramo', '45');
  if (qs.get('cproductor') === '80080') qs.delete('cproductor');

  return Boolean(
    (centidad && citem)
    || (meta.cproductor != null && String(meta.cproductor).trim() !== '')
    || (meta.cgestor != null && String(meta.cgestor).trim() !== '')
    || (meta.cgestor_in != null && String(meta.cgestor_in).trim() !== ''),
  );
}

/** Metadata del canal SSO: snapshot marketplace → JWT → metadataCanal del wizard. */
function readSsoCanalMeta(): Record<string, unknown> {
  const token = getNexusToken(NEXUS_TOKEN_KEY);
  const tokenMeta = token ? decodeNexusTokenMetadata(token) : null;
  const storeMeta = (useWizardStore.getState().metadataCanal as Record<string, unknown> | null) ?? {};
  return {
    ...readMarketplaceActorSnapshot(),
    ...(tokenMeta || {}),
    ...storeMeta,
  };
}

/**
 * Ramo del cuestionario: el del flujo SSO, si no el del plan o el del producto.
 */
export function resolveQuestionnaireCramo(planCramo?: number, productCramo?: number): number {
  const sso = resolveSsoCramo();
  if (sso != null) return sso;
  const plan = Number(planCramo);
  if (Number.isFinite(plan) && plan > 0) return plan;
  const product = Number(productCramo);
  if (Number.isFinite(product) && product > 0) return product;
  return 9;
}

/**
 * Ramo para cotizar: funerario (57 o sin producto) usa el del SSO como hoy;
 * otro producto usa el ramo del plan elegido (el SSO trae el ramo del producto, ej. vida 47,
 * pero el plan está tarifado en su ramo técnico, ej. 1). Igual que SysIP.
 */
export function resolveQuoteCramo(planCramo: number | undefined, fallback: number): number {
  const plan = Number(planCramo);
  const planOk = Number.isFinite(plan) && plan > 0;
  // El ramo del plan manda (SysIP cotiza con item.cramo), también en Funerario 57.
  if (planOk) return plan;
  return resolveSsoCramo() ?? (planOk ? plan : fallback);
}

/** cproducto enviado por el SSO (vacío si el canal no lo declara). */
export function resolveSsoCproducto(): string {
  return String(readSsoCanalMeta().cproducto ?? '').trim();
}

/** Nombre del producto que envía el portal en el SSO (`xproducto`). Vacío si no viene. */
export function resolveSsoXproducto(): string {
  return String(readSsoCanalMeta().xproducto ?? '').trim();
}

/** Ramo enviado por el SSO. `null` si el canal no lo declara. */
export function resolveSsoCramo(): number | null {
  const raw = readSsoCanalMeta().cramo;
  if (raw == null || String(raw).trim() === '') return null;
  const cramo = parseInt(String(raw).trim(), 10);
  return Number.isFinite(cramo) && cramo > 0 ? cramo : null;
}

/** Canal SSO genérico (JWT + sid + snapshot) sin forzar cproducto funerario 57. */
function appendSsoCanalQuery(qs: URLSearchParams): void {
  const meta = readSsoCanalMeta();

  for (const key of FUNERAL_CANAL_QUERY_KEYS) {
    if (meta[key] != null && String(meta[key]).trim() !== '') {
      qs.set(key, String(meta[key]).trim());
    }
  }

  const centidad = meta.centidad != null ? String(meta.centidad).trim().toUpperCase() : '';
  const citemRaw = meta.citem
    ?? (centidad === 'P' ? meta.cproductor : null)
    ?? (centidad === 'C' ? (meta.ccanalalt_in ?? meta.ccanalalt) : null);
  const citem = citemRaw != null && String(citemRaw).trim() !== '' ? String(citemRaw).trim() : '';
  if (centidad && !qs.get('centidad')) qs.set('centidad', centidad);
  if (citem && !qs.get('citem')) qs.set('citem', citem);
  if (!qs.get('centidad') && meta.cproductor != null && String(meta.cproductor).trim() !== '') {
    qs.set('centidad', 'P');
  }
  if (!qs.get('citem') && meta.cproductor != null && String(meta.cproductor).trim() !== '') {
    qs.set('citem', String(meta.cproductor).trim());
  }
  if (meta.cramo != null && String(meta.cramo).trim() !== '') {
    qs.set('cramo', String(meta.cramo).trim());
  }
}

function shouldUseBridgeRules(): boolean {
  if (typeof window === 'undefined') return false;
  const qs = new URLSearchParams(window.location.search);
  return Boolean(qs.get('sid'));
}

export interface UploadResponse {
  success: boolean;
  message: string;
  docType: DocType;
  file: DocumentFile;
  ocr: OcrResult;
  ocrProvider?: string;
  /**
   * `true` cuando el archivo se guardo correctamente pero el OCR no pudo
   * extraer datos (cuota agotada, imagen ilegible, etc.). El cliente debe
   * pedir al usuario que llene el formulario manualmente. NUNCA pre-rellenar
   * con valores por defecto del servidor.
   */
  ocrFailed?: boolean;
  ocrError?: string;
}

/**
 * Error que se lanza cuando el documento subido no coincide
 * con el tipo esperado por el slot (validacion del header por OCR).
 */
export class DocTypeMismatchError extends Error {
  expected: DocType;
  detected: string;
  expectedLabel: string;
  detectedLabel: string;

  constructor(payload: {
    message: string;
    expected: DocType;
    detected: string;
    expectedLabel: string;
    detectedLabel: string;
  }) {
    super(payload.message);
    this.name = 'DocTypeMismatchError';
    this.expected = payload.expected;
    this.detected = payload.detected;
    this.expectedLabel = payload.expectedLabel;
    this.detectedLabel = payload.detectedLabel;
  }
}

/**
 * Uploads a document to the server with upload progress reporting.
 */
export async function uploadDocument(
  file: File,
  docType: DocType,
  onProgress: (pct: number) => void
): Promise<UploadResponse> {
  const form = new FormData();
  form.append('file', file);
  form.append('docType', docType);

  try {
    const response = await api.post<UploadResponse>('/documents/upload', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
      onUploadProgress: (e) => {
        if (e.total) {
          onProgress(Math.round((e.loaded / e.total) * 100));
        }
      },
    });

    return response.data;
  } catch (err) {
    const axErr = err as AxiosError<{
      code?: string;
      message?: string;
      expected?: DocType;
      detected?: string;
      expectedLabel?: string;
      detectedLabel?: string;
    }>;

    const data = axErr.response?.data;
    if (axErr.response?.status === 422 && data?.code === 'DOC_TYPE_MISMATCH') {
      throw new DocTypeMismatchError({
        message: data.message ?? 'El documento no coincide con el tipo solicitado.',
        expected: (data.expected ?? docType) as DocType,
        detected: data.detected ?? 'desconocido',
        expectedLabel: data.expectedLabel ?? String(docType),
        detectedLabel: data.detectedLabel ?? 'documento no reconocido',
      });
    }

    throw err;
  }
}

// ──────────────────────────────────────────────────────────────────────
//  Polizas — integracion La Mundial (cotizar + emitir)
// ──────────────────────────────────────────────────────────────────────

/**
 * Payload del endpoint /api/policies/emit. El backend recibe el `state`
 * COMPLETO del wizard (tomador, vehicle, asegurado, ...) y orquesta
 * cotizacion + emision contra La Mundial. Asi NO hay que duplicar
 * mapeos en el cliente.
 */
export interface EmitPolicyPayload {
  state: unknown;
  plan?: string;
  frecuencia?: string;
}

export interface PolicyQuote {
  mprima: number;
  mprimaext: number;
  ptasa: number;
}

export interface EmittedPolicy {
  /** Alias compat con front antiguo. Igual a `cnpoliza`. */
  number: string;
  /** Numero oficial de poliza La Mundial (ej. "18-1-0000048127"). */
  cnpoliza: string;
  /** Numero de recibo La Mundial (ej. "18-100143232"). */
  cnrecibo: string;
  /** URL al PDF emitido por La Mundial. Vacia en modo legacy/mock. */
  urlpoliza: string;
  /** URL al PDF del Anexo Conductor Habitual (opcional) */
  url_conductor_habitual?: string;
  /** URL PDF Club Arys (cobertura ccober=15). */
  polizaRcv?: import('../types').PolizaRcv;
  url_club_arys?: string;
  /** URL comprobante ingreso de caja Sis2000. */
  url_ingreso_caja?: string;
  /** Anexos del plan (ej. Beneficiario Preferencial de Vida CAPRE). */
  url_anexos?: AnexoPlanDoc[];
  /** Numero de cuota (1 = primera cuota / pago anual). */
  ncuota?: number;
  /** Identificador interno de control (no es el numero de poliza). */
  internalPolicyId: string;
  /** ISO timestamp de emision. */
  emittedAt: string;
  /** Cotizacion usada para emitir (mprima en VES, mprimaext en USD, ptasa Bs/USD). */
  quote?: PolicyQuote;
  /** Metadata adicional (etiquetas de catalogo, fallback flags, etc.). */
  metadata?: Record<string, unknown>;
}

export interface EmitPolicyResponse {
  success: boolean;
  message?: string;
  policy: EmittedPolicy;
}

/**
 * Error tipado para fallos conocidos al emitir poliza.
 * `code` viene del backend y permite UX especifica (placa duplicada,
 * apikey invalida, SP desactualizado, etc.).
 */
export class PolicyEmitError extends Error {
  code: string;
  httpStatus?: number;
  details?: string[];
  internalPolicyId?: string;
  stage?: string;

  constructor(payload: {
    code: string;
    message: string;
    httpStatus?: number;
    details?: string[];
    internalPolicyId?: string;
    stage?: string;
  }) {
    super(payload.message);
    this.name = 'PolicyEmitError';
    this.code = payload.code;
    this.httpStatus = payload.httpStatus;
    this.details = payload.details;
    this.internalPolicyId = payload.internalPolicyId;
    this.stage = payload.stage;
  }
}

export async function emitPolicy(payload: EmitPolicyPayload): Promise<EmitPolicyResponse> {
  const cleanPayload = JSON.parse(JSON.stringify(payload));
  if (cleanPayload.state) {
    const s = cleanPayload.state;
    if (s.hasBeneficiary === false) delete s.beneficiario;
    if (s.differentPayer === false) delete s.pagador;
    if (s.hasDriver === false) delete s.conductor;
    // Si el asegurado es el mismo tomador, no enviamos el objeto asegurado vacío
    if (s.sameInsured === true && !s.titularFromCarnet) delete s.asegurado;
  }

  try {
    const response = await api.post<EmitPolicyResponse>('/policies/emit', cleanPayload);
    return response.data;
  } catch (err) {
    const axErr = err as AxiosError<{
      success?: boolean;
      code?: string;
      message?: string;
      details?: string[];
      internalPolicyId?: string;
      stage?: string;
    }>;
    const data = axErr.response?.data;
    if (data && (data.code || data.message)) {
      throw new PolicyEmitError({
        code: data.code ?? 'POLICY_ERROR',
        message: data.message ?? 'Error emitiendo la poliza.',
        httpStatus: axErr.response?.status,
        details: data.details,
        internalPolicyId: data.internalPolicyId,
        stage: data.stage,
      });
    }
    throw err;
  }
}

export interface QuotePolicyPayload {
  state: unknown;
  /** Código de plan en Sis2000/La Mundial (ej. RCVBAS, RUSPAT, Auto, etc.). */
  plan?: string;
}

export interface QuotePolicyResponse {
  success: boolean;
  mprima: number;
  mprimaext: number;
  ptasa: number;
  coberturas?: PolicyCoverageLine[];
  /** Prima anual USD de Daños a personas y a cosas (completa en la cuota inicial si no es anual). */
  primaCuotaInicial?: number;
  metadata?: Record<string, unknown>;
}

export async function quotePolicy(payload: QuotePolicyPayload): Promise<QuotePolicyResponse> {
  const response = await api.post<QuotePolicyResponse>('/policies/quote', payload);
  return response.data;
}

export interface ClasificarDiligenciaResponse {
  success: boolean;
  itipoDiligencia: 'S' | 'C';
  primaAnualBs: number;
  umbralBs: number;
  tcBcv: number;
  motivo?: string;
}

export async function clasificarDiligencia(payload: {
  state: unknown;
  plan?: string;
  mprima?: number;
  ptasa?: number;
  diligenciaConfig?: Record<string, unknown>;
}): Promise<ClasificarDiligenciaResponse> {
  const response = await api.post<ClasificarDiligenciaResponse>('/policies/clasificar-diligencia', payload);
  return response.data;
}

// ──────────────────────────────────────────────────────────────────────
//  Emisión genérica Exélixi (product-builder → nest-api product-emission)
// ──────────────────────────────────────────────────────────────────────

export interface ExelixiQuotePayload {
  productId: string;
  planName?: string;
}

export interface ExelixiQuoteResponse {
  success: boolean;
  productId: string;
  productName: string;
  planName: string;
  primaTotal: number;
  moneda?: string;
  coberturas?: { name: string; sumaAsegurada: number | null; prima: number | null }[];
}

export async function quoteExelixiPolicy(payload: ExelixiQuotePayload): Promise<ExelixiQuoteResponse> {
  const response = await api.post<ExelixiQuoteResponse>('/exelixi/quote', payload);
  return response.data;
}

export async function emitExelixiPolicy(payload: { state: unknown }): Promise<EmitPolicyResponse> {
  try {
    const response = await api.post<EmitPolicyResponse>('/exelixi/emit', payload);
    return response.data;
  } catch (err) {
    const axErr = err as AxiosError<{
      success?: boolean;
      code?: string;
      message?: string;
    }>;
    const data = axErr.response?.data;
    if (data && (data.code || data.message)) {
      throw new PolicyEmitError({
        code: data.code ?? 'EXELIXI_EMIT_ERROR',
        message: data.message ?? 'Error emitiendo la póliza Exélixi.',
        httpStatus: axErr.response?.status,
      });
    }
    throw err;
  }
}

// ──────────────────────────────────────────────────────────────────────────
//  Meritop — Verificación de Pago Móvil
// ──────────────────────────────────────────────────────────────────────────

export interface VerifyMobilePaymentPayload {
  /** Teléfono de origen: 04XXXXXXXXX */
  sourcePhoneNumber: string;
  /** Código de banco de 4 dígitos (ej. "0172" para Bancamiga) */
  bankCode: string;
  /** Monto en Bs (decimal) */
  amount: number;
  /** Fecha y hora del pago en ISO 8601 (ej. "2025-12-02T13:30:00") */
  paidOn: string;
}

export interface VerifyMobilePaymentResponse {
  success: boolean;
  isVerified: boolean;
  reference: string | null;
  verifiedAmount: number | null;
  verifiedOn: string | null;
  message: string;
  code: string;
}

export class MobilePaymentVerifyError extends Error {
  code: string;
  baCode?: string | null;
  baMessage?: string | null;
  httpStatus?: number;

  constructor(payload: {
    message: string;
    code: string;
    baCode?: string | null;
    baMessage?: string | null;
    httpStatus?: number;
  }) {
    super(payload.message);
    this.name = 'MobilePaymentVerifyError';
    this.code = payload.code;
    this.baCode = payload.baCode;
    this.baMessage = payload.baMessage;
    this.httpStatus = payload.httpStatus;
  }
}

export async function verifyMobilePayment(
  payload: VerifyMobilePaymentPayload
): Promise<VerifyMobilePaymentResponse> {
  try {
    const res = await api.post<VerifyMobilePaymentResponse>(
      '/payments/verify-mobile',
      payload
    );
    return res.data;
  } catch (err) {
    const axErr = err as AxiosError<{
      code?: string;
      message?: string;
      baCode?: string | null;
      baMessage?: string | null;
    }>;
    const data   = axErr.response?.data;
    const status = axErr.response?.status;
    throw new MobilePaymentVerifyError({
      message   : data?.message ?? axErr.message ?? 'Error verificando el pago.',
      code      : data?.code    ?? 'MERITOP_ERROR',
      baCode    : data?.baCode,
      baMessage : data?.baMessage,
      httpStatus: status,
    });
  }
}

// ── SyPago — Débito OTP ───────────────────────────────────────────────────

export interface SypagoOtpRequestPayload {
  documentType   : string;
  documentNumber : string;
  debtorBankCode : string;
  debtorPhone    : string;
  amount         : number;
}

export interface SypagoOtpConfirmPayload {
  documentType   : string;
  documentNumber : string;
  debtorBankCode : string;
  debtorPhone    : string;
  debtorName     : string;
  amount         : number;
  otp            : string;
  concept?       : string;
}

export interface SypagoOtpConfirmResponse {
  success          : boolean;
  transaction_id   : string;
  operation_secret : string;
  mock?            : boolean;
}

export interface SypagoTransactionStatus {
  success        : boolean;
  transaction_id : string;
  status         : string;
  mock?          : boolean;
  [key: string]  : unknown;
}

export class SypagoError extends Error {
  code       : string;
  sypagoCode?: string | null;
  httpStatus?: number;

  constructor(payload: { message: string; code: string; sypagoCode?: string | null; httpStatus?: number }) {
    super(payload.message);
    this.name       = 'SypagoError';
    this.code       = payload.code;
    this.sypagoCode = payload.sypagoCode;
    this.httpStatus = payload.httpStatus;
  }
}

function _throwSypago(err: unknown): never {
  const axErr = err as AxiosError<{ code?: string; message?: string; sypagoCode?: string | null }>;
  const data   = axErr.response?.data;
  const status = axErr.response?.status;
  throw new SypagoError({
    message   : data?.message ?? (axErr as Error).message ?? 'Error con SyPago.',
    code      : data?.code    ?? 'SYPAGO_ERROR',
    sypagoCode: data?.sypagoCode ?? null,
    httpStatus: status,
  });
}

/** Paso 1: solicita que el banco del cliente envíe una OTP */
export async function sypagoRequestOtp(
  payload: SypagoOtpRequestPayload
): Promise<{ success: boolean; message: string; mock?: boolean }> {
  try {
    const res = await api.post('/payments/otp/request', payload);
    return res.data;
  } catch (err) {
    _throwSypago(err);
  }
}

/** Paso 2: envía OTP + datos y ejecuta el débito */
export async function sypagoConfirmOtp(
  payload: SypagoOtpConfirmPayload
): Promise<SypagoOtpConfirmResponse> {
  try {
    const res = await api.post<SypagoOtpConfirmResponse>('/payments/otp/confirm', payload);
    return res.data;
  } catch (err) {
    _throwSypago(err);
  }
}

/** Consulta el estado de una transacción por ID */
export async function sypagoGetStatus(transactionId: string): Promise<SypagoTransactionStatus> {
  try {
    const res = await api.get<SypagoTransactionStatus>(`/payments/otp/status/${transactionId}`);
    return res.data;
  } catch (err) {
    _throwSypago(err);
  }
}

// ── Catálogo INMA ──────────────────────────────────────────────────────────

export interface InmaMarca   { cmarca: string; xmarca: string; }
export interface InmaModelo  { cmodelo: string; xmodelo: string; }
export interface InmaVersion {
  cversion: string;
  xversion: string;
  /** Uso tarifario INMA — se matchea con CategoriaUso.ccategoria_uso */
  ccategotr?: number | string;
  ctipo?: number | string;
  npasajero?: number;
  xtipo?: string;
}
export interface CategoriaUso { ccategoria_uso: number; xcategoria_uso: string; }

export interface ResolverResult {
  success: boolean;
  fallback?: boolean;
  cmarca?: string;
  xmarca?: string;
  cmodelo?: string;
  xmodelo?: string;
  versiones?: InmaVersion[];
  message?: string;
}

export interface PlanRcv {
  cplan:   string;
  xplan?:  string;
  xplan_c?: string;
  cramo?:  number;
  cmoneda?: string;
  cproducto?: string;
  coberturasAdicionales?: { value: string; text: string }[];
}

/** Vigencia por tipo de placa (mavigencias_PR). */
export interface VigenciaPlaca {
  cvigencia: number;
  xvigencia: string;
  /** D = días, M = meses */
  imedida_tiempo: string;
  ntiempo: number;
  /** P = porcentaje */
  itipovalor: string;
  /** % de la prima anual (0.2 … 1) */
  nvalor: number;
}

export const catalogoApi = {
  anios: () =>
    api.get<{ success: boolean; min: number; max: number }>('/catalogo/anios'),
  marcas: (fano: number) =>
    api.get<{ success: boolean; data: InmaMarca[] }>(`/catalogo/marcas?fano=${fano}`),
  modelos: (fano: number, cmarca: string) =>
    api.get<{ success: boolean; data: InmaModelo[] }>(`/catalogo/modelos?fano=${fano}&cmarca=${cmarca}`),
  versiones: (fano: number, cmarca: string, cmodelo: string) =>
    api.get<{ success: boolean; data: InmaVersion[] }>(`/catalogo/versiones?fano=${fano}&cmarca=${cmarca}&cmodelo=${cmodelo}`),
  /** Categorías de uso aplicables a la versión (depende de la versión seleccionada). */
  categoriasUso: (fano: number, cmarca: string, cmodelo: string, cversion: string) =>
    api.get<{ success: boolean; data: CategoriaUso[] }>(
      `/catalogo/categorias-uso?fano=${fano}&cmarca=${cmarca}&cmodelo=${cmodelo}&cversion=${cversion}`,
    ),
  /** Resuelve texto libre (de OCR) → cmarca + cmodelo + versiones en una sola llamada */
  resolver: (fano: number, marca: string, modelo: string) =>
    api.get<ResolverResult>(`/catalogo/resolver?fano=${fano}&marca=${encodeURIComponent(marca)}&modelo=${encodeURIComponent(modelo)}`),
  /** Vigencias de placa extranjera (mavigencias_PR): 15 días a 12 meses con % de la prima anual. */
  vigencias: (iplaca: 'N' | 'E' | 'B' = 'E') =>
    api.get<{ success: boolean; data: VigenciaPlaca[] }>(`/catalogo/vigencias?iplaca=${iplaca}`),
  /**
   * Planes RCV — La Mundial valrep/planes/v2 filtrados por cproductor del token SSO.
   * ctipo: 1=particular, 4=moto, 3=pick-up, etc.
   * iplaca: N=nacional, E=extranjera, B=binacional (spBuscaPlan bnacional).
   */
  planesRcv: (ctipo?: number, iplaca?: 'N' | 'E' | 'B', cproductor?: number | string) => {
    const qs = new URLSearchParams();
    if (ctipo != null) qs.set('ctipo', String(ctipo));
    if (iplaca) qs.set('iplaca', iplaca);
    if (cproductor != null && String(cproductor).trim() !== '') {
      qs.set('cproductor', String(cproductor).trim());
      qs.set('centidad', 'P');
      qs.set('citem', String(cproductor).trim());
    }
    const hasEntity = appendCanalEntityQuery(qs);
    if (shouldUseBridgeRules() || hasEntity) qs.set('bridge', '1');
    const query = qs.toString();
    return api.get<{
      success: boolean;
      planes: PlanRcv[];
      mensaje?: string;
      canalVisibility?: CanalVisibility | null;
    }>(
      `/catalogo/planes${query ? `?${query}` : ''}`,
    );
  },
  canalVisibility: (params?: { cproducto?: string; cramo?: number }) => {
    const qs = new URLSearchParams();
    if (params?.cproducto) qs.set('cproducto', params.cproducto);
    if (params?.cramo != null) qs.set('cramo', String(params.cramo));
    const hasEntity = appendCanalEntityQuery(qs);
    if (shouldUseBridgeRules() || hasEntity) qs.set('bridge', '1');
    const query = qs.toString();
    return api.get<{ success: boolean; canalVisibility: CanalVisibility | null }>(
      `/catalogo/canal-visibility${query ? `?${query}` : ''}`,
    );
  },
};

// ──────────────────────────────────────────────────────────────────────
//  Personas (producto Funerario, ramo 9) — planes y cotización
// ──────────────────────────────────────────────────────────────────────

export interface PlanParentescoPer {
  cparen: number;
  xparentesco: string;
  min_edad: number;
  max_edad: number;
}

export interface PlanPer {
  cplan: string;
  xplan?: string;
  cramo?: number;
  cmoneda?: string;
  nmax_dep?: number | null;
  maxAsegurados?: number;
  parentescos?: PlanParentescoPer[];
  /** Días de vigencia (Viajero / maplanes_frec). */
  ndias?: number | null;
  /** Viajero: rango de días del viaje que admite el plan. */
  ndiasMin?: number | null;
  ndiasMax?: number | null;
}

/** Asegurado que se envía a la cotización de personas (formato amigable). */
export interface CotizacionPerAsegurado {
  /** Código de parentesco (1=Titular, 2=Cónyuge…). */
  parentesco: number | string;
  identificacion: string;
  fechaNac: string;
}

export interface CotizacionPerPayload {
  cplan: string;
  asegurados: CotizacionPerAsegurado[];
  ifrecuencia: string;
  cramo?: number;
  /** Viajero prorrata: días del plan elegido. */
  ndias?: number;
  fdesde?: string;
  fhasta?: string;
}

export const personasApi = {
  /** Planes del cproducto que trae el SSO. El ramo del token se conserva salvo producto 57. */
  planes: (cramo = 9) => {
    const qs = new URLSearchParams();
    qs.set('cramo', String(cramo));
    appendFuneralCanalQuery(qs);
    return api.get<{ success: boolean; planes: PlanPer[] }>(`/personas/planes?${qs.toString()}`);
  },
  /** Cotización de personas (getCotizacionPer). */
  cotizar: (payload: CotizacionPerPayload) =>
    api.post<QuotePolicyResponse>('/personas/cotizacion', payload),
};

export const patrimonialApi = {
  /** El ramo del SSO manda; `cramo` solo se usa si el canal no lo declara. */
  planes: (cramo?: number) => {
    const qs = new URLSearchParams();
    const ramo = resolveSsoCramo() ?? cramo;
    if (ramo != null) qs.set('cramo', String(ramo));
    appendSsoCanalQuery(qs);
    return api.get<{ success: boolean; planes: PlanRcv[] }>(`/patrimonial/planes?${qs.toString()}`);
  },
  cotizar: (payload: {
    cplan: string;
    cramo?: number;
    ifrecuencia?: string;
    pdescuento?: number;
    precargo?: number;
    cproductor?: string | number;
    centidad?: string;
    citem?: string | number;
  }) => {
    const canal = readSsoCanalMeta();
    const cramo = resolveSsoCramo() ?? payload.cramo;
    // citem puede ser un canal alterno (centidad C): solo cproductor identifica al productor.
    const effectiveProductor = payload.cproductor ?? canal.cproductor;
    const effectiveCentidad = payload.centidad ?? canal.centidad ?? (effectiveProductor ? 'P' : undefined);
    const effectiveCitem = payload.citem ?? (effectiveProductor ? String(effectiveProductor) : canal.citem);
    return api.post<QuotePolicyResponse>('/patrimonial/cotizacion', {
      ...payload,
      cramo,
      ...(effectiveProductor ? { cproductor: String(effectiveProductor) } : {}),
      ...(effectiveCentidad ? { centidad: String(effectiveCentidad) } : {}),
      ...(effectiveCitem ? { citem: String(effectiveCitem) } : {}),
    });
  },
};

// ──────────────────────────────────────────────────────────────────────
//  Catálogos de La Mundial — Estados, Ciudades y Listas (valrep)
// ──────────────────────────────────────────────────────────────────────

export interface CatalogItem {
  code: number | string;
  label: string;
  ndias?: number | null;
}

/** Caché en módulo — persiste durante la sesión, evita re-fetches */
const _valrepCache: Record<string, CatalogItem[]> = {};

async function _fetchValrep(path: string): Promise<CatalogItem[]> {
  if (_valrepCache[path]) return _valrepCache[path];
  const { data } = await api.get<{ ok: boolean; items: CatalogItem[] }>(path);
  const items = data?.items ?? [];
  _valrepCache[path] = items;
  return items;
}

/** Lista de estados venezolanos con código La Mundial */
export function getEstados(): Promise<CatalogItem[]> {
  return _fetchValrep('/valrep/state');
}

/**
 * Ciudades del estado indicado (cestado = código numérico La Mundial).
 * Si no se pasa cestado, devuelve todas las ciudades del país.
 * Cada estado se cachea por separado.
 */
export function getCiudades(cestado?: number | null): Promise<CatalogItem[]> {
  const path = cestado ? `/valrep/city?cestado=${cestado}` : '/valrep/city';
  return _fetchValrep(path);
}

/**
 * Lista genérica de La Mundial.
 * @param domain  SEXO | EDOCIVIL | PARENTESCOS | FRECUENCIAS | MATIPCANAL
 */
export function getValrepList(domain: string): Promise<CatalogItem[]> {
  return _fetchValrep(`/valrep/list/${domain.toUpperCase()}`);
}

/** Profesiones (maprofes → cprofesion). */
export function getProfesiones(): Promise<CatalogItem[]> {
  return _fetchValrep('/valrep/profesiones');
}

/** Ocupaciones (maocupac → cocupacion). */
export function getOcupaciones(): Promise<CatalogItem[]> {
  return _fetchValrep('/valrep/ocupaciones');
}

/** Actividades económicas (maactivi → cactividad). */
export function getActividades(): Promise<CatalogItem[]> {
  return _fetchValrep('/valrep/actividades');
}

/**
 * Frecuencias dinámicas por plan y ramo.
 */
/** Lista de productores / brokers para emisión backoffice (opcionalmente filtrada por cproducto). */
export function getBrokers(cproducto?: string): Promise<CatalogItem[]> {
  const prod = cproducto?.trim();
  const path = prod ? `/valrep/brokers?cproducto=${encodeURIComponent(prod)}` : '/valrep/brokers';
  return _fetchValrep(path);
}

export async function getFrecuenciasByPlan(cplan: string, cramo: number = 9): Promise<CatalogItem[]> {
  const { data } = await api.post<{ ok: boolean; items: CatalogItem[] }>('/valrep/frecuencia', { cplan, cramo });
  return data?.items ?? [];
}

// ──────────────────────────────────────────────────────────────────────
//  Cuestionario de salud funerario (preguntas Exélixi + persistencia BD)
// ──────────────────────────────────────────────────────────────────────

export type HealthQuestionType = 'boolean' | 'text' | 'select' | 'multi_select';

export interface HealthQuestion {
  id: string;
  type: HealthQuestionType;
  label: string;
  description?: string;
  required?: boolean;
  plans: string[];
  showIf?: { field: string; equals: boolean | string };
  options?: { value: string; label: string }[];
  /** Si true, la respuesta debe ser Sí (p. ej. términos). Destildar deja el cuestionario incompleto. */
  blockIfFalse?: boolean;
  blockReason?: string;
}

export async function fetchFuneralHealthQuestions(cplan: string, cramo?: number, cproducto?: string): Promise<HealthQuestion[]> {
  const qs = new URLSearchParams({ cplan });
  if (cramo != null && Number.isFinite(cramo) && cramo > 0) qs.set('cramo', String(cramo));
  if (cproducto) qs.set('cproducto', cproducto);
  const { data } = await api.get<{ success: boolean; questions: HealthQuestion[] }>(
    `/funeral/health-questions?${qs.toString()}`,
  );
  return data?.questions ?? [];
}

export interface SaveHealthAnswersPayload {
  sessionId: string;
  cplan: string;
  cramo?: number;
  cproducto?: string;
  tomadorRif?: string;
  planName?: string;
  answers: Record<string, unknown>;
}

export async function saveFuneralHealthAnswers(payload: SaveHealthAnswersPayload): Promise<void> {
  await api.post('/funeral/health-answers', payload);
}

export interface FuneralSubmissionResult {
  id: string;
  estado: string;
  scoreTotal: number;
}

export interface SubmitFuneralReviewPayload {
  sessionId: string;
  cplan: string;
  cramo?: number;
  cproducto?: string;
  tomador: Record<string, unknown>;
  asegurado?: Record<string, unknown>;
  sameInsured?: boolean;
  hasBeneficiary?: boolean;
  beneficiario?: Record<string, unknown>;
  /** BF de tomador J (raíz del wizard); Emisión lo reenvía intacto a mesa técnica / cobro. */
  beneficiario_final?: Record<string, unknown>;
  funeral?: Record<string, unknown>;
  selectedPlan: Record<string, unknown>;
  quote?: Record<string, unknown> | null;
  quoteState?: string;
  healthAnswers: Record<string, unknown>;
  documents?: Record<string, unknown>;
  metadataCanal?: Record<string, unknown> | null;
  cproveedor?: number | string;
  /** true si hay puente de módulos: verde → Pagos en la misma sesión, sin correo. */
  directCheckout?: boolean;
  /** Solicitud ya enviada a mesa en esta sesión: el servidor no deja crear otra. */
  priorSubmission?: { id: string; sessionId: string; verdict: string } | null;
}

/** Recargo/descuento del cuestionario aplicado a la prima (servidor). */
export interface PremiumAdjust {
  base: { mprima: number; mprimaext: number };
  quote: { mprima: number; mprimaext: number; ptasa: number };
  porAsegurado: {
    key: string;
    label: string;
    recargoPct: number;
    descuentoPct: number;
    netoPct: number;
    primaBaseExt: number;
    primaAjustadaExt: number;
  }[];
}

export async function submitFuneralPolicyReview(
  payload: SubmitFuneralReviewPayload,
): Promise<{
  submission: FuneralSubmissionResult;
  scoring: { total: number; verdict?: string; verdictMessage?: string };
  quote?: PolicyQuote | null;
  premiumAdjust?: PremiumAdjust | null;
  /** Semáforo verde o plan sin preguntas: sigue al pago en la misma sesión (sin correo). */
  directPay?: boolean;
  /** Datos de cobro obligatorio para Pagos (mismo formato que el link del correo). */
  checkoutPatch?: Record<string, unknown>;
}> {
  try {
    const { data } = await api.post<{
      success: boolean;
      submission: FuneralSubmissionResult;
      scoring: { total: number; verdict?: string; verdictMessage?: string };
      quote?: PolicyQuote | null;
      premiumAdjust?: PremiumAdjust | null;
      directPay?: boolean;
      checkoutPatch?: Record<string, unknown>;
    }>('/funeral/submissions', payload);
    return {
      submission: data.submission,
      scoring: data.scoring,
      quote: data.quote,
      premiumAdjust: data.premiumAdjust,
      directPay: data.directPay === true && Boolean(data.checkoutPatch),
      checkoutPatch: data.checkoutPatch,
    };
  } catch (err) {
    const axErr = err as AxiosError<{ success?: boolean; code?: string; message?: string }>;
    const data = axErr.response?.data;
    if (data && (data.code || data.message)) {
      throw new PolicyEmitError({
        code: data.code ?? 'SUBMISSION_ERROR',
        message: data.message ?? 'No se pudo registrar la solicitud.',
        httpStatus: axErr.response?.status,
        stage: 'validate',
      });
    }
    throw err;
  }
}

/** Valida titular/plan (y plan/proveedor en Combinado 51) en el servidor antes de continuar. */
export async function validateFuneralEmission(payload: {
  state: unknown;
  plan?: string;
}): Promise<{
  success: boolean;
  validation?: unknown;
  authorizedPlan?: unknown;
  authorizedProveedor?: ProveedorItem;
}> {
  try {
    const response = await api.post<{
      success: boolean;
      validation?: unknown;
      authorizedPlan?: unknown;
      authorizedProveedor?: ProveedorItem;
    }>(
      '/personas/validacion',
      payload,
    );
    return response.data;
  } catch (err) {
    const axErr = err as AxiosError<{
      success?: boolean;
      code?: string;
      message?: string;
      stage?: string;
    }>;
    const data = axErr.response?.data;
    if (data && (data.code || data.message)) {
      throw new PolicyEmitError({
        code: data.code ?? 'PERSONAS_VALIDATION_ERROR',
        message: data.message ?? 'No se pudo validar la emisión.',
        httpStatus: axErr.response?.status,
        stage: data.stage ?? 'validate',
      });
    }
    throw err;
  }
}

export type { ProveedorItem };


/**
 * Consulta proveedores de servicio para un plan vía /valrep/proveedores (o /v1/partner/starter/proveedores/list).
 */
export async function getProveedores(params: {
  cplan: string;
  /** Ramo del plan: obligatorio (sin valor por defecto, para no consultar proveedores de otro ramo). */
  cramo: number | string;
  centidad?: string;
  citem?: string;
  cci_rif?: string | number;
  cclave_num?: number;
}): Promise<ProveedorItem[]> {
  const cramo = Number(params.cramo);
  if (!params.cplan || !Number.isFinite(cramo) || cramo <= 0) {
    throw new Error('getProveedores: cplan y cramo son obligatorios');
  }
  const qs = new URLSearchParams({
    cplan: params.cplan,
    cramo: String(cramo),
  });
  if (params.centidad) qs.set('centidad', params.centidad);
  if (params.citem) qs.set('citem', params.citem);
  if (params.cci_rif) qs.set('cci_rif', String(params.cci_rif));
  if (params.cclave_num != null) qs.set('cclave_num', String(params.cclave_num));

  const response = await api.get<{
    ok?: boolean;
    items?: ProveedorItem[];
    data?: ProveedorItem[] | { items?: ProveedorItem[] };
  }>(`/valrep/proveedores?${qs.toString()}`);

  const resData = response.data;
  let list: ProveedorItem[] = [];
  if (resData?.items && Array.isArray(resData.items)) {
    list = resData.items;
  } else if (Array.isArray(resData?.data)) {
    list = resData.data;
  } else if (
    typeof resData?.data === 'object' &&
    resData.data !== null &&
    'items' in resData.data &&
    Array.isArray((resData.data as { items?: ProveedorItem[] }).items)
  ) {
    list = (resData.data as { items?: ProveedorItem[] }).items!;
  }

  return list.map((item) => ({
    ...item,
    xproveedor: String(item.xproveedor || item.xcliente || '').trim(),
    xcliente: String(item.xcliente || item.xproveedor || '').trim(),
    cplan: item.cplan || params.cplan,
    cramo: item.cramo ?? cramo,
    itiposerv: item.itiposerv,
  }));
}




// ──────────────────────────────────────────────────────────────────────
//  Patrimonial (Riesgos Generales, ramo 20) — planes, cotización y emisión
// ──────────────────────────────────────────────────────────────────────

export interface QuoteGeneralRisksDto {
  cramo: number;
  cplan: string;
  ptasamon?: number;
  cuotas?: number;
  ifrecuencia?: string;
  pdescuento?: number;
  precargo?: number;
}

export type CotizacionPatrimonialPayload = Partial<QuoteGeneralRisksDto> & {
  cplan: string;
};

export interface QuoteGeneralRisksResponse extends QuotePolicyResponse {
  status: boolean;
  data: Array<{
    ccobertura: number | string;
    xcobertura: string;
    msuma: number;
    mprima: number;
    mprimaext: number;
  }>;
  recordset?: unknown[];
}

export interface CreateEmissionGeneralRiskDto {
  keys: {
    cnpoliza_rel: string | null;
    cplan: string;
    cramo: number;
  };
  tomador: {
    tipo_tomador: string;
    rif_tomador: number;
    nombre_tomador: string;
    apellido_tomador: string;
    sexo_tomador: string;
    estado_civil_tomador: string;
    fnac_tomador: string;
    telefono_tomador: string;
    correo_tomador: string;
    estado_tomador: string;
    ciudad_tomador: string;
    direccion_tomador: string;
  };
  asegurado: {
    tipo_asegurado: string;
    rif_asegurado: number;
    nombre_asegurado: string;
    apellido_asegurado: string;
    sexo_asegurado: string;
    estado_civil_asegurado: string;
    fnac_asegurado: string;
    telefono_asegurado: string;
    correo_asegurado: string;
    estado_asegurado: string;
    ciudad_asegurado: string;
    direccion_asegurado: string;
  };
  bien_asegurado: {
    xdescrip1: string;
    xdescrip2: string;
    xdescrip3: string;
    xdescrip4: string;
  };
  suma_asegurada: number;
  prima: number;
  ptasamon: number;
  femision: string;
  fdesde: string;
  fhasta: string;
  dec_persona_politica: number;
  dec_term_y_cod: number;
  cproductor: number;
  ifrecuencia: string;
  ctipocanal: string | null;
  ccanalalt: string | null;
  cscanalalt: string | null;
  xfuente: string;
}

export interface EmissionGeneralRiskResponse extends EmitPolicyResponse {
  status: boolean;
  message: string;
  cnpoliza: string;
  urlpoliza: string;
  lapso: number;
  mes: string;
  cnrecibo: string;
  ncuota: number;
}

export interface SubmitPatrimonialReviewPayload {
  sessionId: string;
  cplan: string;
  cramo?: number;
  tomador: Record<string, unknown>;
  asegurado?: Record<string, unknown>;
  sameInsured?: boolean;
  patrimoniales?: Record<string, unknown>;
  selectedPlan: Record<string, unknown>;
  quote?: Record<string, unknown> | null;
  quoteState?: string;
  documents?: Record<string, unknown>;
  metadataCanal?: Record<string, unknown> | null;
}

export async function submitPatrimonialPolicyReview(
  payload: SubmitPatrimonialReviewPayload,
): Promise<{ submission: FuneralSubmissionResult }> {
  try {
    const { data } = await api.post<{
      success: boolean;
      submission: FuneralSubmissionResult;
    }>('/patrimonial/submissions', payload);
    return { submission: data.submission };
  } catch (err) {
    const axErr = err as AxiosError<{ success?: boolean; code?: string; message?: string }>;
    const data = axErr.response?.data;
    if (data && (data.code || data.message)) {
      throw new PolicyEmitError({
        code: data.code ?? 'SUBMISSION_ERROR',
        message: data.message ?? 'No se pudo registrar la solicitud patrimonial.',
        httpStatus: axErr.response?.status,
        stage: 'submission',
      });
    }
    throw err;
  }
}

