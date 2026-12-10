import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check, X, Loader2, ClipboardList, User, AlertTriangle,
  History, ExternalLink, FileDown, ArrowLeft,
  RefreshCw, Mail, ShieldCheck, Inbox, Phone, Search,
} from 'lucide-react';
import { readConfigPanelContext, canalDisplayLabel } from './configPanelContext';
import { resolveNexusApiUrl } from '../nexus/nexus-core';
import { publicAsset, moduleApiBase } from '../lib/app-base';
import { formatHealthScoreNumber, formatHealthScoreSigned } from '../lib/formatHealthScore';
import { parseFuneralScoringRules } from './FuneralScoringRulesEditor';

const NEXUS_URL = resolveNexusApiUrl(import.meta.env.VITE_NEXUS_API_URL);
const PANEL = readConfigPanelContext();
const EMPRESA_ID = PANEL.empresaId;

type ScoreLine = {
  questionId: string;
  type?: 'boolean' | 'text' | 'select' | 'multi_select';
  label: string;
  answer: unknown;
  points: number;
  insuredLabel?: string;
};

type Submission = {
  id: string;
  estado: string;
  sessionId: string;
  canal: string;
  tomadorRif?: string;
  tomadorNombre?: string;
  tomadorEmail?: string;
  cplan: string;
  planName?: string;
  cramo?: number;
  scoreTotal: number;
  scoreBreakdown: ScoreLine[];
  healthAnswers: Record<string, unknown>;
  snapshot: {
    tomador?: Record<string, unknown>;
    asegurado?: Record<string, unknown>;
    beneficiario?: Record<string, unknown>;
                funeral?: {
                  frecuencia?: string;
                  beneficiarios?: Record<string, unknown>[];
                  asegurados?: Record<string, unknown>[];
                };
    reviewAlerts?: {
      emails?: string[];
      notifiedAt?: string;
      warning?: string;
      results?: Array<{ to: string; sent?: boolean; error?: string }>;
    };
    reviewDecision?: {
      action?: string;
      reviewedBy?: string;
      reviewedAt?: string;
      reason?: string;
      paymentEmailTo?: string;
      paymentEmailSent?: boolean;
      paymentEmailError?: string;
      clientEmailTo?: string;
      clientEmailSent?: boolean;
      clientEmailError?: string;
    };
    documents?: Record<string, {
      ocr?: Record<string, unknown>;
      file?: { url?: string; name?: string };
    }>;
    emission?: {
      cnpoliza?: string;
      cnrecibo?: string;
      urlpoliza?: string;
      url_ingreso_caja?: string;
      url_conductor_habitual?: string;
      url_club_arys?: string;
      emittedAt?: string;
    };
    selectedPlan?: { name?: string; cplan?: string };
    quote?: { mprima?: number; mprimaext?: number; ptasa?: number };
    /** Recargo/descuento del cuestionario aplicado a la prima. */
    premiumAdjust?: {
      base?: { mprimaext?: number };
      quote?: { mprimaext?: number };
      porAsegurado?: {
        key: string;
        label: string;
        recargoPct: number;
        descuentoPct: number;
        netoPct: number;
        lines?: { questionId: string; label?: string; recargoPct: number; descuentoPct: number }[];
      }[];
    } | null;
    metadataCanal?: Record<string, unknown>;
  };
  paymentUrl?: string | null;
  paymentSid?: string | null;
  paymentExpiresAt?: string | null;
  cnpoliza?: string | null;
  cnrecibo?: string | null;
  urlpoliza?: string | null;
  emittedAt?: string | null;
  rejectReason?: string | null;
  reviewedBy?: string | null;
  reviewedAt?: string | null;
  createdAt: string;
  updatedAt?: string;
  emailSent?: boolean;
  emailError?: string;
};

type ListFilter = 'pending' | 'history' | 'all';

const HISTORY_STATES = new Set(['approved', 'rejected', 'paid', 'expired']);

function estadoLabel(estado: string): string {
  const map: Record<string, string> = {
    pending: 'Pendiente',
    approved: 'Aprobada',
    rejected: 'Rechazada',
    paid: 'Pagada',
    expired: 'Expirada',
  };
  return map[estado] ?? estado;
}

function formatDate(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return iso;
  return d.toLocaleString('es-VE', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function beneficiaryLines(sub: Submission): string[] {
  const list = sub.snapshot?.funeral?.beneficiarios;
  if (Array.isArray(list) && list.length > 0) {
    return list.map((b) => {
      const pct = b.pporcen != null && String(b.pporcen).trim() !== ''
        ? ` · ${b.pporcen}%`
        : '';
      return `${personLabel(b)}${pct}`;
    });
  }
  const one = personLabel(sub.snapshot?.beneficiario);
  return one === '—' ? [] : [one];
}

function personLabel(p?: Record<string, unknown>): string {
  if (!p) return '—';
  const name = [p.nombre, p.apellido].filter(Boolean).join(' ').trim();
  const doc = [p.tipoDoc, p.identificacion].filter(Boolean).join('-').trim();
  return name || doc || '—';
}

function personPhone(p?: Record<string, unknown>): string {
  if (!p) return '';
  const raw = p.telefono ?? p.celular ?? p.telefono_tomador ?? p.phone;
  return String(raw ?? '').trim();
}

function submissionPhone(sub: Submission): string {
  const funeral = sub.snapshot?.funeral;
  const firstInsured = Array.isArray(funeral?.asegurados) ? funeral.asegurados[0] : undefined;
  return (
    personPhone(sub.snapshot?.tomador)
    || personPhone(sub.snapshot?.asegurado)
    || personPhone(firstInsured)
    || ''
  );
}

type DocLink = { key: string; label: string; url: string; kind: 'policy' | 'annex' | 'upload' };

const OCR_DOC_LABELS: Record<string, string> = {
  cedula: 'Cédula del tomador',
  cedula_titular: 'Cédula del titular',
  cedula_beneficiario: 'Cédula del beneficiario',
  rif: 'RIF',
  licencia: 'Licencia',
  certificado: 'Certificado médico',
  pasaporte: 'Pasaporte',
};

/** Uploads OCR viven en `/ocr/files/...`, no en `/emision/files/...`. */
function resolveDocUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return trimmed;

  const withOcrFilesPrefix = (pathname: string): string => {
    if (pathname.startsWith('/ocr/files/')) return pathname;
    if (pathname.startsWith('/files/')) return `/ocr${pathname}`;
    const filesAt = pathname.indexOf('/files/');
    if (filesAt >= 0) return `/ocr${pathname.slice(filesAt)}`;
    return pathname;
  };

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      u.pathname = withOcrFilesPrefix(u.pathname);
      return u.toString();
    } catch {
      return trimmed;
    }
  }

  const path = withOcrFilesPrefix(trimmed.startsWith('/') ? trimmed : `/${trimmed}`);
  try {
    return `${window.location.origin}${path}`;
  } catch {
    return path;
  }
}

/** URLs canónicas (sin firma) de /files que la mesa abre en el navegador. */
function urlsParaFirmar(sub: Submission): string[] {
  const out = new Set<string>();
  const emission = sub.snapshot?.emission;
  for (const u of [sub.urlpoliza, emission?.urlpoliza, emission?.url_ingreso_caja, emission?.url_conductor_habitual, emission?.url_club_arys]) {
    if (typeof u === 'string' && u.includes('/files/')) out.add(u.trim());
  }
  const docs = sub.snapshot?.documents;
  if (docs && typeof docs === 'object') {
    for (const v of Object.values(docs)) {
      const u = v?.file?.url;
      if (typeof u === 'string' && u) out.add(u.trim());
    }
  }
  return [...out];
}

function strUrl(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return t || undefined;
}

function isPolicyPdfUrl(url: string): boolean {
  const lower = url.toLowerCase();
  if (lower.includes('/pagos/') || lower.includes('wizardstep=5')) return false;
  return true;
}

function collectPolicyDocLinks(sub: Submission, firmadas: Record<string, string> = {}): DocLink[] {
  const items: DocLink[] = [];
  const emission = sub.snapshot?.emission;

  const push = (key: string, label: string, url: unknown, kind: DocLink['kind']) => {
    const resolved = strUrl(url);
    if (!resolved || !isPolicyPdfUrl(resolved)) return;
    items.push({ key, label, url: resolveDocUrl(firmadas[resolved] || resolved), kind });
  };

  push('poliza', 'Cuadro de póliza (PDF)', sub.urlpoliza ?? emission?.urlpoliza, 'policy');
  push('ingreso', 'Ingreso de caja', emission?.url_ingreso_caja, 'annex');
  push('conductor', 'Anexo conductor habitual', emission?.url_conductor_habitual, 'annex');
  push('arys', 'Club Arys', emission?.url_club_arys, 'annex');

  return items;
}

function collectUploadDocLinks(sub: Submission, firmadas: Record<string, string> = {}): DocLink[] {
  const items: DocLink[] = [];
  const docs = sub.snapshot?.documents;
  if (!docs || typeof docs !== 'object') return items;

  for (const [docKey, docVal] of Object.entries(docs)) {
    const fileUrl = docVal?.file?.url;
    if (fileUrl) {
      items.push({
        key: `upload-${docKey}`,
        label: OCR_DOC_LABELS[docKey] ?? `Documento ${docKey}`,
        url: resolveDocUrl(firmadas[fileUrl.trim()] || fileUrl),
        kind: 'upload',
      });
    }
  }
  return items;
}

function policyNumber(sub: Submission): string | undefined {
  return strUrl(sub.cnpoliza) ?? strUrl(sub.snapshot?.emission?.cnpoliza);
}

function receiptNumber(sub: Submission): string | undefined {
  return strUrl(sub.cnrecibo) ?? strUrl(sub.snapshot?.emission?.cnrecibo);
}

const PANEL_TOKEN_KEY = 'emision_revision_token';
const REFRESH_MS = 2 * 60 * 1000;

function readPanelToken(): string {
  try {
    const fromUrl = new URL(window.location.href).searchParams.get('token')?.trim();
    if (fromUrl) {
      const clean = fromUrl.replace(/^Bearer\s+/i, '').replace(/\s+/g, '');
      try {
        sessionStorage.setItem(PANEL_TOKEN_KEY, clean);
      } catch {
        /* ignore */
      }
      return clean;
    }
  } catch {
    /* ignore */
  }
  try {
    return (sessionStorage.getItem(PANEL_TOKEN_KEY) || '')
      .replace(/^Bearer\s+/i, '')
      .replace(/\s+/g, '')
      .trim();
  } catch {
    return '';
  }
}

function replacePanelToken(next: string) {
  const token = String(next || '').trim();
  if (!token) return;
  try {
    sessionStorage.setItem(PANEL_TOKEN_KEY, token);
  } catch {
    /* ignore */
  }
  try {
    const url = new URL(window.location.href);
    url.searchParams.set('token', token);
    window.history.replaceState({}, '', url.toString());
  } catch {
    /* ignore */
  }
}

function jwtScope(token: string): string {
  try {
    const part = token.split('.')[1];
    if (!part) return '';
    const json = atob(part.replace(/-/g, '+').replace(/_/g, '/'));
    const payload = JSON.parse(json) as { scope?: string };
    return String(payload.scope ?? '');
  } catch {
    return '';
  }
}

async function postRefresh(path: string, current: string): Promise<string | null> {
  const res = await fetch(`${NEXUS_URL}${path}`, {
    method: 'POST',
    headers: { ...authHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: current }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.token) return null;
  return String(data.token);
}

async function bootstrapRevisionToken(): Promise<boolean> {
  const { bootstrapPanelToken } = await import('./panelTokenBootstrap');
  const token = await bootstrapPanelToken({
    panel: 'revision',
    empresaId: EMPRESA_ID || 1,
  });
  if (!token) return false;
  replacePanelToken(token);
  return true;
}

async function refreshRevisionToken(): Promise<boolean> {
  const current = readPanelToken();
  try {
    if (current) {
      const scope = jwtScope(current);
      const paths =
        scope === 'config-panel'
          ? ['/api/config/refresh-token', '/api/funeral-submissions/refresh-token']
          : ['/api/funeral-submissions/refresh-token'];
      let next: string | null = null;
      for (const path of paths) {
        next = await postRefresh(path, current);
        if (next) break;
      }
      if (next) {
        replacePanelToken(next);
        return true;
      }
    }
    // Iframe SysIP: token ausente, tenant/SSO o firmado con otro JWT_SECRET.
    return bootstrapRevisionToken();
  } catch {
    return bootstrapRevisionToken();
  }
}

function reviewerLabel(): string {
  const token = readPanelToken();
  try {
    const part = token.split('.')[1];
    if (part) {
      const payload = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/'))) as {
        reviewerEmail?: string;
        reviewerNombre?: string;
        cusuario?: string;
        empresaNombre?: string;
      };
      const fromToken = [
        payload.reviewerEmail,
        payload.reviewerNombre,
        payload.cusuario,
        payload.empresaNombre,
      ]
        .map((v) => String(v || '').trim())
        .find(Boolean);
      if (fromToken) return fromToken.slice(0, 128);
    }
  } catch {
    /* ignore */
  }
  return String(PANEL.cusuario || PANEL.empresaNombre || 'mesa-tecnica').slice(0, 128);
}

function authHeaders(): Record<string, string> {
  const token = readPanelToken();
  const h: Record<string, string> = { Accept: 'application/json' };
  if (token) {
    h.Authorization = `Bearer ${token}`;
    h['x-revision-token'] = token;
  }
  const key = import.meta.env.VITE_NEXUS_API_KEY ?? '';
  if (key) h['x-api-key'] = key;
  return h;
}

function ReviewerEmailsBox({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch(`${NEXUS_URL}/api/config/${EMPRESA_ID}/funerario/emision`);
        const data = await res.json().catch(() => ({}));
        const rules = parseFuneralScoringRules(data?.data?.healthScoringRules);
        setText(rules.reviewerEmails.join('\n'));
      } catch {
        /* ignore */
      }
    })();
  }, []);

  async function save() {
    setSaving(true);
    setMsg('');
    try {
      const resGet = await fetch(`${NEXUS_URL}/api/config/${EMPRESA_ID}/funerario/emision`);
      const data = await resGet.json().catch(() => ({}));
      const rules = parseFuneralScoringRules(data?.data?.healthScoringRules);
      const emails = text
        .split(/[\n,;]+/)
        .map((e) => e.trim().toLowerCase())
        .filter((e) => e.includes('@'));
      const put = await fetch(`${NEXUS_URL}/api/config/${EMPRESA_ID}/funerario/emision`, {
        method: 'PUT',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          healthScoringRules: { ...rules, reviewerEmails: emails },
        }),
      });
      if (!put.ok) {
        setMsg('No se pudo guardar. Reabre el enlace de revisión.');
        return;
      }
      setText(emails.join('\n'));
      setMsg(emails.length ? `${emails.length} correo(s) guardados.` : 'Lista vacía. No se enviarán alertas.');
    } catch {
      setMsg('No se pudo conectar a Nexus.');
    } finally {
      setSaving(false);
    }
  }

  const modal = (
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-[#091133]/50 backdrop-blur-sm" onClick={onClose} aria-hidden />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="alerts-title"
        className="relative w-full max-w-lg rounded-2xl bg-white shadow-2xl overflow-hidden"
      >
        <div className="px-5 py-4 border-b border-slate-100 flex items-start gap-3">
          <span className="w-10 h-10 rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 text-white grid place-items-center shrink-0">
            <Mail size={16} />
          </span>
          <div className="min-w-0 flex-1">
            <p id="alerts-title" className="text-sm font-black text-slate-900">Quién recibe las referidas</p>
            <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
              Un correo por línea. Se guarda en la empresa y se avisa a todos cuando una solicitud entra a mesa.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-10 h-10 rounded-xl border border-slate-200 grid place-items-center text-slate-500 hover:text-slate-800"
            aria-label="Cerrar"
          >
            <X size={16} />
          </button>
        </div>
        <div className="px-5 py-4">
          <textarea
            className="w-full text-sm border border-slate-200 rounded-xl px-3 py-2.5 min-h-[7rem] outline-none focus:border-indigo-400 bg-slate-50/50"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="autorizador@lamundialdeseguros.com"
          />
          <div className="flex flex-wrap items-center gap-2 mt-3">
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving}
              className="text-xs font-bold px-4 py-2.5 min-h-[40px] rounded-xl bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {saving ? 'Guardando…' : 'Guardar correos'}
            </button>
            {msg && (
              <span className={`text-[11px] font-semibold ${
                msg.includes('No se') ? 'text-rose-600' : 'text-emerald-700'
              }`}
              >
                {msg}
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  return createPortal(modal, document.body);
}

/** Cajón de texto (detalle "Especifique"): por tipo o, en solicitudes viejas sin `type`, por la etiqueta. */
function isTextLine(line: ScoreLine): boolean {
  if (line.type) return line.type === 'text';
  return /^(detalle de:|especifique)/i.test(String(line.label ?? '').trim());
}

function formatDetailText(v: unknown): string {
  const t = v == null ? '' : String(v).trim();
  return t ? `«${t}»` : '(sin texto)';
}

function formatAnswer(v: unknown): string {
  if (v === true) return 'Sí';
  if (v === false) return 'No';
  if (v == null || v === '') return '—';
  return String(v);
}

function estadoBadge(estado: string) {
  const map: Record<string, string> = {
    pending: 'bg-amber-100 text-amber-800 border-amber-200',
    approved: 'bg-emerald-100 text-emerald-800 border-emerald-200',
    rejected: 'bg-rose-100 text-rose-800 border-rose-200',
    paid: 'bg-indigo-100 text-indigo-800 border-indigo-200',
    expired: 'bg-slate-100 text-slate-600 border-slate-200',
  };
  return map[estado] ?? 'bg-slate-100 text-slate-700 border-slate-200';
}

function displayScoreTotal(scoreTotal: number, breakdown?: ScoreLine[]): number {
  if (Array.isArray(breakdown) && breakdown.length > 0) {
    return breakdown.reduce((acc, line) => {
      const n = Number(line.points);
      return acc + (Number.isFinite(n) ? n : 0);
    }, 0);
  }
  const n = Number(scoreTotal);
  return Number.isFinite(n) ? n : 0;
}

function scoreTone(score: number): string {
  if (score >= 70) return 'bg-rose-50 text-rose-700 border-rose-200';
  if (score >= 30) return 'bg-amber-50 text-amber-800 border-amber-200';
  return 'bg-emerald-50 text-emerald-700 border-emerald-200';
}

function scoreBandHint(score: number): string {
  if (score >= 70) return 'Alto';
  if (score >= 30) return 'Medio';
  return 'Bajo';
}

function collectOcrBlocks(sub: Submission): { key: string; label: string; ocr: Record<string, unknown> }[] {
  const docs = sub.snapshot?.documents;
  if (!docs) return [];
  return ['cedula', 'cedula_titular', 'cedula_beneficiario']
    .map((key) => {
      const ocr = docs[key]?.ocr;
      if (!ocr || typeof ocr !== 'object') return null;
      const entries = Object.entries(ocr).filter(([, v]) => v != null && String(v).trim());
      if (!entries.length) return null;
      return { key, label: OCR_DOC_LABELS[key] ?? key, ocr };
    })
    .filter((x): x is { key: string; label: string; ocr: Record<string, unknown> } => x != null);
}

function BrandBar({ className = '' }: { className?: string }) {
  return <div className={`revision-brand-bar ${className}`} aria-hidden />;
}

function MundialLogo({ compact = false }: { compact?: boolean }) {
  const [imgError, setImgError] = useState(false);
  if (imgError) {
    return (
      <div className="leading-tight shrink-0">
        <p className={`font-wordmark text-indigo-700 ${compact ? 'text-base' : 'text-xl'}`}>La Mundial</p>
        {!compact && (
          <p className="text-[9px] font-bold tracking-[0.22em] text-slate-400 uppercase">de Seguros</p>
        )}
      </div>
    );
  }
  return (
    <img
      src={publicAsset('logo-lamundial-sidebar.png')}
      alt="La Mundial de Seguros"
      className={
        compact
          ? 'h-8 w-auto object-contain shrink-0'
          : 'h-10 sm:h-11 w-auto max-w-[190px] object-contain shrink-0'
      }
      onError={() => setImgError(true)}
      draggable={false}
    />
  );
}

function DocLinkCard({ doc }: { doc: DocLink }) {
  const isPolicy = doc.kind === 'policy';
  return (
    <a
      href={doc.url}
      target="_blank"
      rel="noopener noreferrer"
      className={`group flex items-center gap-3 rounded-xl border px-3.5 py-3 transition-all active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40 ${
        isPolicy
          ? 'border-indigo-200 bg-indigo-50/60 text-indigo-950 hover:border-indigo-300 hover:bg-indigo-50'
          : 'border-slate-200 bg-white text-slate-800 hover:border-slate-300 hover:bg-slate-50'
      }`}
    >
      <span className={`grid place-items-center w-10 h-10 rounded-lg shrink-0 ${
        isPolicy ? 'bg-indigo-700 text-white' : 'bg-slate-100 text-slate-600'
      }`}
      >
        {isPolicy ? <FileDown size={17} /> : <ExternalLink size={15} />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-bold leading-tight">{doc.label}</span>
        <span className="block text-[11px] text-slate-500 truncate mt-0.5">Abrir documento</span>
      </span>
      <span className="text-[11px] font-bold text-indigo-700 shrink-0 group-hover:underline">Ver</span>
    </a>
  );
}

function ScoringCard({ total, breakdown }: { total: number; breakdown: ScoreLine[] }) {
  return (
    <div className="revision-card overflow-hidden min-w-0">
      <div className="flex items-center justify-between gap-2 px-4 py-3 bg-gradient-to-r from-indigo-50/90 to-white border-b border-slate-100">
        <div className="flex items-center gap-2">
          <span className="grid place-items-center w-8 h-8 rounded-lg bg-gradient-to-br from-indigo-500 to-violet-600 text-white shrink-0">
            <ClipboardList size={14} />
          </span>
          <div>
            <h3 className="text-sm font-black text-slate-900 leading-tight">Puntaje de salud</h3>
            <p className="text-[10px] text-slate-500">Respuestas que sumaron %</p>
          </div>
        </div>
        <span className={`text-xs font-black px-2.5 py-1 rounded-lg border ${scoreTone(total)}`}>
          {formatHealthScoreNumber(total)} pts · {scoreBandHint(total)}
        </span>
      </div>
      <ul className="p-3 grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5">
        {breakdown.length === 0 ? (
          <li className="text-sm text-slate-500 py-2 sm:col-span-2">Sin desglose de preguntas.</li>
        ) : (
          breakdown.map((line) => (
            <li
              key={line.questionId}
              className="flex items-start justify-between gap-2 text-xs border-b border-slate-100 pb-1.5"
            >
              <div className="min-w-0">
                <p className="font-semibold text-slate-800 leading-snug">
                  {line.insuredLabel ? `${line.insuredLabel} · ` : ''}
                  {line.label}
                </p>
                {isTextLine(line) ? (
                  <p className="text-[10px] text-slate-600 whitespace-pre-wrap break-words">
                    Detalle: {formatDetailText(line.answer)}
                  </p>
                ) : (
                  <p className="text-[10px] text-slate-500">Resp: {formatAnswer(line.answer)}</p>
                )}
              </div>
              <span className="font-bold text-indigo-700 shrink-0 tabular-nums">
                {formatHealthScoreSigned(Number(line.points))}%
              </span>
            </li>
          ))
        )}
      </ul>
    </div>
  );
}

function CompactSummaryCard({
  selected,
  primaLabel,
  beneficiaries,
  polNum,
  recNum,
  emittedWhen,
}: {
  selected: Submission;
  primaLabel: string | null;
  beneficiaries: string[];
  polNum?: string;
  recNum?: string;
  emittedWhen?: string | null;
}) {
  const phone = submissionPhone(selected);
  return (
    <div className="revision-card overflow-hidden min-w-0">
      <BrandBar />
      <div className="p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <span className="grid place-items-center w-11 h-11 rounded-xl bg-indigo-700 text-white text-sm font-black shrink-0">
              {initials(selected.tomadorNombre || selected.tomadorRif)}
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5 mb-0.5">
                <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${estadoBadge(selected.estado)}`}>
                  {estadoLabel(selected.estado)}
                </span>
                <span className="text-[10px] text-slate-400 font-mono">#{selected.id.slice(0, 8)}</span>
              </div>
              <h2 className="font-display text-lg sm:text-xl font-black text-indigo-900 leading-tight break-words">
                {selected.tomadorNombre || 'Tomador'}
              </h2>
              <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-slate-500">
                {selected.tomadorRif && (
                  <span className="inline-flex items-center gap-1">
                    <User size={11} className="text-indigo-400" />
                    {selected.tomadorRif}
                  </span>
                )}
                {phone && (
                  <span className="inline-flex items-center gap-1">
                    <Phone size={11} className="text-indigo-400" />
                    <a href={`tel:${phone.replace(/\s/g, '')}`} className="text-indigo-700 font-semibold hover:underline">
                      {phone}
                    </a>
                  </span>
                )}
                {selected.tomadorEmail && (
                  <span className="inline-flex items-center gap-1 min-w-0 max-w-full">
                    <Mail size={11} className="text-indigo-400 shrink-0" />
                    <span className="break-all">{selected.tomadorEmail}</span>
                  </span>
                )}
              </div>
            </div>
          </div>
          <div className="flex gap-2 shrink-0">
            <div className={`rounded-lg border px-3 py-1.5 text-center min-w-[64px] ${scoreTone(displayScoreTotal(selected.scoreTotal, selected.scoreBreakdown))}`}>
              <p className="text-base font-black tabular-nums leading-none">
                {formatHealthScoreNumber(displayScoreTotal(selected.scoreTotal, selected.scoreBreakdown))}
              </p>
              <p className="text-[8px] uppercase font-bold mt-0.5 tracking-wider">Score</p>
            </div>
            {primaLabel && (
              <div className="rounded-lg border border-indigo-100 bg-indigo-50 px-3 py-1.5 text-center min-w-[64px]">
                <p className="text-base font-black tabular-nums leading-none text-indigo-800">{primaLabel}</p>
                <p className="text-[8px] uppercase font-bold mt-0.5 tracking-wider text-indigo-400">Prima</p>
              </div>
            )}
          </div>
        </div>

        <dl className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-x-4 gap-y-2 mt-3 pt-3 border-t border-slate-100 text-xs">
          <div>
            <dt className="text-[9px] font-bold text-slate-400 uppercase">Plan</dt>
            <dd className="font-semibold text-slate-800 mt-0.5 leading-snug">
              {selected.planName || selected.snapshot?.selectedPlan?.name || selected.cplan}
            </dd>
          </div>
          <div>
            <dt className="text-[9px] font-bold text-slate-400 uppercase">Código</dt>
            <dd className="font-semibold text-slate-800 mt-0.5">
              {selected.cplan}
              {selected.cramo != null ? ` · R${selected.cramo}` : ''}
            </dd>
          </div>
          <div>
            <dt className="text-[9px] font-bold text-slate-400 uppercase">Frecuencia</dt>
            <dd className="font-semibold text-slate-800 mt-0.5">
              {selected.snapshot?.funeral?.frecuencia || '—'}
            </dd>
          </div>
          <div>
            <dt className="text-[9px] font-bold text-slate-400 uppercase">Teléfono</dt>
            <dd className="font-semibold text-slate-800 mt-0.5">
              {phone || <span className="text-slate-400 italic">Sin teléfono</span>}
            </dd>
          </div>
          <div>
            <dt className="text-[9px] font-bold text-slate-400 uppercase">Tomador</dt>
            <dd className="font-medium text-slate-800 mt-0.5 leading-snug">{personLabel(selected.snapshot?.tomador)}</dd>
          </div>
          <div>
            <dt className="text-[9px] font-bold text-slate-400 uppercase">Titular</dt>
            <dd className="font-medium text-slate-800 mt-0.5 leading-snug">{personLabel(selected.snapshot?.asegurado)}</dd>
          </div>
          <div>
            <dt className="text-[9px] font-bold text-slate-400 uppercase">Póliza</dt>
            <dd className="font-medium text-slate-800 mt-0.5">
              {polNum || <span className="text-slate-400 italic">Pendiente</span>}
            </dd>
          </div>
        </dl>

        {selected.snapshot?.premiumAdjust && (
          <div className="mt-2 pt-2 border-t border-slate-100">
            <p className="text-[9px] font-bold text-slate-400 uppercase mb-1">Recargo / descuento del cuestionario</p>
            <p className="text-[11px] text-slate-700">
              Prima base ${Number(selected.snapshot.premiumAdjust.base?.mprimaext ?? 0).toFixed(2)} → prima cobrada $
              {Number(selected.snapshot.premiumAdjust.quote?.mprimaext ?? 0).toFixed(2)}
            </p>
            <ul className="mt-1 space-y-0.5">
              {(selected.snapshot.premiumAdjust.porAsegurado ?? []).map((p) => (
                <li key={p.key} className="text-[11px] text-slate-700">
                  <span className="font-semibold">{p.label}</span>:{' '}
                  {p.recargoPct > 0 ? `+${p.recargoPct}% recargo` : ''}
                  {p.recargoPct > 0 && p.descuentoPct > 0 ? ' · ' : ''}
                  {p.descuentoPct > 0 ? `−${p.descuentoPct}% descuento` : ''}
                  {p.recargoPct === 0 && p.descuentoPct === 0 ? 'sin ajuste' : ''}
                  {p.lines && p.lines.length > 0 && (
                    <span className="text-slate-500"> ({p.lines.map((l) => l.label || l.questionId).join(', ')})</span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        {beneficiaries.length > 0 && (
          <div className="mt-2 pt-2 border-t border-slate-100">
            <p className="text-[9px] font-bold text-slate-400 uppercase mb-1">Beneficiarios</p>
            <ul className="flex flex-wrap gap-1">
              {beneficiaries.map((line) => (
                <li key={line} className="text-[11px] rounded-md bg-slate-50 px-2 py-0.5 text-slate-700">
                  {line}
                </li>
              ))}
            </ul>
          </div>
        )}

        {(Array.isArray(selected.snapshot?.reviewAlerts?.results) &&
          selected.snapshot.reviewAlerts.results.length > 0) ||
        selected.snapshot?.reviewAlerts?.warning ? (
          <div className="mt-2 pt-2 border-t border-slate-100">
            <p className="text-[9px] font-bold text-slate-400 uppercase mb-1">Avisos a mesa</p>
            {selected.snapshot?.reviewAlerts?.warning && (
              <p className="text-[11px] text-amber-700 mb-1">{selected.snapshot.reviewAlerts.warning}</p>
            )}
            {Array.isArray(selected.snapshot?.reviewAlerts?.results) &&
              selected.snapshot.reviewAlerts.results.length > 0 && (
              <ul className="flex flex-wrap gap-1">
                {selected.snapshot.reviewAlerts.results.map((r) => (
                  <li
                    key={r.to}
                    className={`text-[11px] rounded-md px-2 py-0.5 ${
                      r.sent ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-700'
                    }`}
                  >
                    {r.to}{r.sent ? '' : ' · no enviado'}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}

        {selected.snapshot?.reviewDecision?.reviewedBy && (
          <div className="mt-2 pt-2 border-t border-slate-100">
            <p className="text-[9px] font-bold text-slate-400 uppercase mb-1">Quién autorizó</p>
            <p className="text-[11px] text-slate-700">
              {selected.snapshot.reviewDecision.reviewedBy}
              {selected.snapshot.reviewDecision.action === 'rejected' ? ' · rechazó' : ' · aprobó'}
            </p>
          </div>
        )}

        <div className="flex flex-wrap gap-1.5 mt-3 pt-3 border-t border-slate-100">
          {[
            { label: 'Solicitud', value: formatDate(selected.createdAt) },
            {
              label: 'Revisión',
              value: selected.reviewedAt
                ? `${formatDate(selected.reviewedAt)}${selected.reviewedBy ? ` · ${selected.reviewedBy}` : ''}`
                : 'Pendiente',
            },
            {
              label: 'Emisión',
              value: emittedWhen ? formatDate(emittedWhen) : '—',
            },
          ].map((item) => (
            <span
              key={item.label}
              className="inline-flex items-center gap-1 rounded-lg bg-slate-50 border border-slate-100 px-2 py-1 text-[10px] text-slate-600"
            >
              <span className="font-bold text-slate-400 uppercase">{item.label}</span>
              {item.value}
            </span>
          ))}
          {recNum && (
            <span className="inline-flex items-center rounded-lg bg-slate-50 border border-slate-100 px-2 py-1 text-[10px] text-slate-600">
              <span className="font-bold text-slate-400 uppercase mr-1">Recibo</span>
              {recNum}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

function DecisionPanel({
  acting,
  rejectReason,
  onRejectReason,
  onApprove,
  onReject,
  className = '',
  compact = false,
}: {
  acting: boolean;
  rejectReason: string;
  onRejectReason: (v: string) => void;
  onApprove: () => void;
  onReject: () => void;
  className?: string;
  compact?: boolean;
}) {
  return (
    <div
      className={
        compact
          ? `min-w-0 w-full ${className}`
          : `revision-decision-card rounded-2xl p-4 sm:p-5 min-w-0 w-full overflow-hidden ${className}`
      }
    >
      {!compact && <BrandBar className="w-full rounded-t-xl mb-4" />}
      <p className="text-xs font-black uppercase tracking-[0.14em] text-indigo-800 mb-2">
        Decisión del técnico
      </p>
      <button
        type="button"
        disabled={acting}
        onClick={onApprove}
        className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-indigo-700 text-white text-sm font-bold hover:bg-indigo-800 disabled:opacity-50 min-h-[44px] shadow-lg shadow-indigo-700/25 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40 mb-2"
      >
        {acting ? <Loader2 size={18} className="animate-spin" /> : <Check size={18} />}
        Autorizar pago
      </button>
      <div className="flex flex-col gap-2 w-full min-w-0">
        <input
          type="text"
          placeholder="Motivo de rechazo (opcional)"
          value={rejectReason}
          onChange={(e) => onRejectReason(e.target.value)}
          className="w-full min-w-0 text-sm border border-slate-200 rounded-xl px-3 min-h-[44px] bg-white focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/20 outline-none"
        />
        <button
          type="button"
          disabled={acting}
          onClick={onReject}
          className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-3 rounded-xl border-2 border-rose-200 bg-white text-rose-700 text-sm font-bold hover:bg-rose-50 disabled:opacity-50 min-h-[44px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500/30"
        >
          <X size={16} /> Rechazar
        </button>
      </div>
    </div>
  );
}

function initials(name?: string | null): string {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '—';
  return parts.slice(0, 2).map((p) => p[0]?.toUpperCase() ?? '').join('');
}

export function EmisionRevisionPanel() {
  const [list, setList] = useState<Submission[]>([]);
  const [selected, setSelected] = useState<Submission | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [acting, setActing] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [filter, setFilter] = useState<ListFilter>('pending');
  // Búsqueda en el servidor por nombre, cédula/RIF, correo o póliza: llega a cualquier solicitud, no solo a las últimas.
  const [busqueda, setBusqueda] = useState('');
  const [busquedaAplicada, setBusquedaAplicada] = useState('');
  useEffect(() => {
    const id = window.setTimeout(() => setBusquedaAplicada(busqueda.trim()), 400);
    return () => window.clearTimeout(id);
  }, [busqueda]);
  const [showRawSnapshot, setShowRawSnapshot] = useState(false);
  const [mobileDetail, setMobileDetail] = useState(false);
  const [alertsOpen, setAlertsOpen] = useState(false);

  const applyRows = useCallback(
    (raw: Submission[]) => {
      let rows = raw;
      if (filter === 'history') {
        rows = rows.filter((s) => HISTORY_STATES.has(s.estado));
        rows.sort((a, b) => {
          const dateA = Date.parse(a.reviewedAt || a.updatedAt || a.createdAt);
          const dateB = Date.parse(b.reviewedAt || b.updatedAt || b.createdAt);
          return dateB - dateA;
        });
      }
      setList(rows);
      if (selected && !rows.find((s) => s.id === selected.id)) {
        setSelected(null);
        setMobileDetail(false);
      }
    },
    [filter, selected],
  );

  const loadList = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const q = filter === 'pending' ? '&estado=pending' : '';
      const buscar = busquedaAplicada.length >= 2 ? `&q=${encodeURIComponent(busquedaAplicada)}` : '';
      const url = `${NEXUS_URL}/api/funeral-submissions?empresaId=${EMPRESA_ID}${q}${buscar}&limit=${buscar ? 500 : 200}`;
      let res = await fetch(url, { headers: authHeaders() });
      let data = await res.json().catch(() => ({}));
      if (res.status === 403 && (await refreshRevisionToken())) {
        res = await fetch(url, { headers: authHeaders() });
        data = await res.json().catch(() => ({}));
      }
      if (!res.ok) {
        setError(data.message || `Error HTTP ${res.status}`);
        setList([]);
        return;
      }
      applyRows(data.data ?? []);
    } catch {
      setError('No se pudo conectar con Nexus.');
    } finally {
      setLoading(false);
    }
  }, [filter, busquedaAplicada, applyRows]);

  useEffect(() => {
    void (async () => {
      await refreshRevisionToken();
      await loadList();
    })();
    const id = window.setInterval(() => {
      void refreshRevisionToken();
    }, REFRESH_MS);
    return () => window.clearInterval(id);
  }, [loadList]);

  useEffect(() => {
    document.documentElement.classList.add('revision-page');
    document.body.classList.add('revision-page');
    return () => {
      document.documentElement.classList.remove('revision-page');
      document.body.classList.remove('revision-page');
    };
  }, []);

  async function loadDetail(id: string) {
    const res = await fetch(
      `${NEXUS_URL}/api/funeral-submissions/${id}?empresaId=${EMPRESA_ID}`,
      { headers: authHeaders() },
    );
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.data) setSelected(data.data);
  }

  async function approve(id: string) {
    setActing(true);
    try {
      const res = await fetch(`${NEXUS_URL}/api/funeral-submissions/${id}/approve`, {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reviewedBy: reviewerLabel(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.message || 'No se pudo aprobar');
        return;
      }
      await loadList();
      setSelected(data.data);
    } finally {
      setActing(false);
    }
  }

  async function reject(id: string) {
    setActing(true);
    try {
      const res = await fetch(`${NEXUS_URL}/api/funeral-submissions/${id}/reject`, {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reviewedBy: reviewerLabel(),
          reason: rejectReason,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.message || 'No se pudo rechazar');
        return;
      }
      setRejectReason('');
      await loadList();
      setSelected(data.data);
    } finally {
      setActing(false);
    }
  }

  // URLs firmadas del OCR (servidor de Emisión las pide); si falla, se usan las actuales.
  const [firmadas, setFirmadas] = useState<Record<string, string>>({});
  useEffect(() => {
    setFirmadas({});
    if (!selected) return;
    const urls = urlsParaFirmar(selected);
    if (urls.length === 0) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`${moduleApiBase()}/revision/firmar-archivos`, {
          method: 'POST',
          headers: { ...authHeaders(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ urls }),
        });
        const data = await res.json().catch(() => ({}));
        if (!cancelled && res.ok && data?.urls && typeof data.urls === 'object') setFirmadas(data.urls);
      } catch {
        /* sin firma: se usa la URL actual */
      }
    })();
    return () => { cancelled = true; };
  }, [selected]);

  const quote = selected?.snapshot?.quote;
  const emission = selected?.snapshot?.emission;
  const policyDocs = selected ? collectPolicyDocLinks(selected, firmadas) : [];
  const uploadDocs = selected ? collectUploadDocLinks(selected, firmadas) : [];
  const ocrBlocks = selected ? collectOcrBlocks(selected) : [];
  const beneficiaries = selected ? beneficiaryLines(selected) : [];
  const polNum = selected ? policyNumber(selected) : undefined;
  const recNum = selected ? receiptNumber(selected) : undefined;
  const emittedWhen = selected?.emittedAt ?? emission?.emittedAt;
  const emptyMessage = busquedaAplicada.length >= 2
    ? `No hay solicitudes que coincidan con «${busquedaAplicada}» en esta pestaña.`
    : filter === 'pending'
      ? 'No hay solicitudes pendientes de revisión.'
      : filter === 'history'
        ? 'No hay registros en el histórico (aprobadas, rechazadas o pagadas).'
        : 'No hay solicitudes registradas para esta empresa.';

  const pendingCount = list.filter((s) => s.estado === 'pending').length;
  const filterTabs: { key: ListFilter; label: string }[] = [
    { key: 'pending', label: 'Pendientes' },
    { key: 'history', label: 'Histórico' },
    { key: 'all', label: 'Todas' },
  ];

  const openSubmission = (s: Submission) => {
    setSelected(s);
    setShowRawSnapshot(false);
    setMobileDetail(true);
    void loadDetail(s.id);
  };

  const primaLabel = quote?.mprimaext != null
    ? `$${Number(quote.mprimaext).toFixed(2)}`
    : quote?.mprima != null
      ? `$${Number(quote.mprima).toFixed(2)}`
      : null;

  return (
    <div className="revision-shell">
      <header className={`revision-topbar ${mobileDetail && selected ? 'hidden md:block' : ''}`}>
        <BrandBar />
        <div className="revision-topbar__inner">
          <div className="flex items-center gap-3 min-w-0">
            <span className="md:hidden"><MundialLogo compact /></span>
            <span className="hidden md:inline-flex"><MundialLogo /></span>
            <div className="hidden md:block w-px h-10 bg-slate-200 shrink-0" aria-hidden />
            <div className="min-w-0">
              <p className="text-[10px] font-bold tracking-[0.16em] text-[#E84F51] uppercase inline-flex items-center gap-1.5">
                <ShieldCheck size={11} />
                Mesa técnica · Funerario
              </p>
              <h1 className="font-display text-lg md:text-xl text-[#0F1A5A] leading-tight">
                Autorización de pólizas
              </h1>
              <p className="text-xs text-slate-500 truncate">
                Empresa #{EMPRESA_ID} · {canalDisplayLabel(PANEL.canal)}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setAlertsOpen((v) => !v)}
              className={`inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-bold min-h-[40px] ${
                alertsOpen
                  ? 'border-indigo-300 bg-indigo-50 text-indigo-800'
                  : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-200'
              }`}
            >
              <Mail size={14} />
              Alertas
            </button>
            {filter === 'pending' && !loading && (
              <div className="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-1.5">
                <span className="w-7 h-7 rounded-lg bg-amber-500 text-white grid place-items-center font-black text-sm tabular-nums">
                  {pendingCount}
                </span>
                <span className="hidden sm:block text-left">
                  <span className="block text-xs font-black text-amber-900 leading-tight">Por revisar</span>
                  <span className="block text-[10px] text-amber-700 font-medium">Bandeja</span>
                </span>
              </div>
            )}
          </div>
        </div>
      </header>

      <div className={`revision-body ${
        mobileDetail && selected?.estado === 'pending' ? 'revision-body--mobile-decision' : ''
      }`}>
        <aside className={`revision-inbox ${mobileDetail && selected ? 'hidden md:flex' : ''}`}>
          <div className="revision-inbox__head">
            <span className="w-8 h-8 rounded-lg bg-white/15 grid place-items-center">
              <Inbox size={15} />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-black leading-tight">Bandeja</p>
              <p className="text-[10px] text-white/80 font-medium truncate">Elige un caso para revisar</p>
            </div>
            {!loading && (
              <span className="ml-auto text-xs font-black bg-white/20 rounded-full px-2.5 py-0.5 tabular-nums">
                {list.length}
              </span>
            )}
          </div>
          <div className="revision-inbox__tools">
            <div className="inline-flex p-0.5 rounded-xl bg-white border border-slate-200">
              {filterTabs.map(({ key, label }) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setFilter(key)}
                  className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 min-h-[36px] ${
                    filter === key
                      ? 'bg-[#0F1A5A] text-white'
                      : 'text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  {key === 'pending' && <Inbox size={11} />}
                  {key === 'history' && <History size={11} />}
                  {label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => void loadList()}
              className="ml-auto inline-flex items-center gap-1 text-[11px] font-bold text-[#0F1A5A] min-h-[36px] px-2"
            >
              <RefreshCw size={12} />
              Actualizar
            </button>
          </div>
          <div className="mx-3 mt-2 shrink-0 relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" aria-hidden />
            <input
              type="search"
              value={busqueda}
              onChange={(e) => setBusqueda(e.target.value)}
              placeholder="Buscar por nombre, cédula o póliza"
              aria-label="Buscar solicitudes por nombre, cédula o póliza"
              maxLength={80}
              className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 bg-white text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-100 focus:border-indigo-400"
            />
          </div>
          {error && (
            <div className="mx-3 mt-2 shrink-0 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 flex items-start gap-2">
              <AlertTriangle size={14} className="shrink-0 mt-0.5" /> {error}
            </div>
          )}
          {alertsOpen && (
            <div className="mx-3 mt-2 shrink-0 max-h-40 overflow-y-auto revision-detail-scroll">
              <ReviewerEmailsBox onClose={() => setAlertsOpen(false)} />
            </div>
          )}
          <div className="revision-inbox-list space-y-1.5">
              {loading ? (
                <div className="py-16 flex justify-center">
                  <Loader2 className="animate-spin text-indigo-600" size={28} />
                </div>
              ) : list.length === 0 ? (
                <p className="py-12 px-4 text-sm text-slate-500 text-center">{emptyMessage}</p>
              ) : (
                list.map((s) => {
                  const pts = displayScoreTotal(s.scoreTotal, s.scoreBreakdown);
                  const phone = submissionPhone(s);
                  return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => openSubmission(s)}
                    className={`revision-inbox-item w-full text-left rounded-xl p-2.5 min-h-[56px] touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40 ${
                      selected?.id === s.id ? 'revision-inbox-item--active' : ''
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      <span className="grid place-items-center w-11 h-11 rounded-xl bg-gradient-to-br from-indigo-100 to-violet-100 text-indigo-800 text-xs font-black shrink-0">
                        {initials(s.tomadorNombre || s.tomadorRif)}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-start justify-between gap-2">
                          <span className="font-bold text-sm text-slate-900 leading-tight truncate">
                            {s.tomadorNombre || s.tomadorRif || 'Sin nombre'}
                          </span>
                          <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border shrink-0 ${estadoBadge(s.estado)}`}>
                            {estadoLabel(s.estado)}
                          </span>
                        </span>
                        <p className="text-xs text-slate-500 mt-1 truncate">
                          {s.planName || `Plan ${s.cplan}`}
                          {phone ? ` · ${phone}` : ''}
                        </p>
                        <div className="flex items-center justify-between gap-2 mt-2">
                          <p className="text-[10px] text-slate-400">{formatDate(s.reviewedAt || s.createdAt)}</p>
                          <span className={`text-[10px] font-black px-2 py-0.5 rounded-md border ${scoreTone(pts)}`}>
                            {formatHealthScoreNumber(pts)} pts · {scoreBandHint(pts)}
                          </span>
                        </div>
                      </span>
                    </div>
                  </button>
                  );
                })
              )}
            </div>
          </aside>

          <main className={`revision-main revision-detail-scroll ${
            !(mobileDetail && selected) ? 'hidden md:flex' : ''
          }`}
          >
            {!selected ? (
              <div className="revision-empty">
                <span className="revision-empty-icon mx-auto mb-5 grid place-items-center w-20 h-20 rounded-2xl text-[#0F1A5A]">
                  <ClipboardList size={36} strokeWidth={1.5} />
                </span>
                <h2 className="font-display text-xl font-black text-slate-900 mb-2">Elige un caso de la bandeja</h2>
                <p className="text-sm text-slate-500 max-w-md leading-relaxed">
                  Revisa puntaje, identidad y documentos. Luego autorizas el pago o rechazas la solicitud.
                </p>
                <ol className="mt-5 flex flex-wrap justify-center gap-2 text-[11px] font-bold text-slate-500">
                  <li className="px-2.5 py-1 rounded-full bg-slate-50 border border-slate-200">1. Selecciona</li>
                  <li className="px-2.5 py-1 rounded-full bg-slate-50 border border-slate-200">2. Revisa scoring</li>
                  <li className="px-2.5 py-1 rounded-full bg-slate-50 border border-slate-200">3. Autoriza o rechaza</li>
                </ol>
                {pendingCount > 0 && (
                  <p className="mt-5 text-xs font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-full px-3 py-1.5">
                    {pendingCount} pendiente{pendingCount === 1 ? '' : 's'} por revisar
                  </p>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                <button
                  type="button"
                  onClick={() => setMobileDetail(false)}
                  className="md:hidden inline-flex items-center gap-1.5 text-sm font-bold text-indigo-700 min-h-[44px] px-1"
                >
                  <ArrowLeft size={16} />
                  Volver al listado
                </button>

                {selected.estado === 'paid' && (
                  <p className="text-xs text-indigo-900 bg-indigo-50 border border-indigo-100 rounded-lg px-3 py-2">
                    Póliza pagada y emitida{polNum ? ` · ${polNum}` : ''}.
                  </p>
                )}
                {selected.estado === 'approved' && (
                  <p className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-100 rounded-lg px-3 py-2">
                    Aprobada {formatDate(selected.reviewedAt)}.
                    {selected.emailSent
                      ? ' Correo con link de pago enviado.'
                      : selected.emailError
                        ? ` Correo falló: ${selected.emailError}`
                        : ' Link de pago generado.'}
                  </p>
                )}
                {selected.estado === 'rejected' && (
                  <p className="text-xs text-rose-800 bg-rose-50 border border-rose-100 rounded-lg px-3 py-2">
                    Rechazada{selected.reviewedAt ? ` ${formatDate(selected.reviewedAt)}` : ''}.
                    {selected.rejectReason ? ` Motivo: ${selected.rejectReason}` : ''}
                    {selected.emailSent
                      ? ' Correo de rechazo enviado al tomador.'
                      : selected.emailError
                        ? ` Correo al tomador no salió: ${selected.emailError}`
                        : selected.tomadorEmail
                          ? ' El correo de rechazo no se confirmó.'
                          : ' Sin correo del tomador: no se envió aviso.'}
                  </p>
                )}
                {selected.estado === 'expired' && (
                  <p className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                    Link expirado{selected.paymentExpiresAt ? ` (${formatDate(selected.paymentExpiresAt)})` : ''}.
                  </p>
                )}

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start min-w-0">
                  <div className="lg:col-span-8 xl:col-span-9 space-y-4 min-w-0">
                    <CompactSummaryCard
                      selected={selected}
                      primaLabel={primaLabel}
                      beneficiaries={beneficiaries}
                      polNum={polNum}
                      recNum={recNum}
                      emittedWhen={emittedWhen}
                    />

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <ScoringCard
                        total={displayScoreTotal(selected.scoreTotal, selected.scoreBreakdown)}
                        breakdown={selected.scoreBreakdown ?? []}
                      />

                      <div className="revision-card overflow-hidden min-w-0">
                        <div className="flex items-center gap-2 px-4 py-2.5 bg-slate-50/90 border-b border-slate-100">
                          <FileDown size={14} className="text-indigo-700" />
                          <h3 className="text-[11px] font-black uppercase tracking-[0.12em] text-indigo-900">
                            Documentos y enlaces
                          </h3>
                          <span className="ml-auto text-[10px] font-semibold text-slate-400">
                            {policyDocs.length + uploadDocs.length} archivo
                            {policyDocs.length + uploadDocs.length === 1 ? '' : 's'}
                          </span>
                        </div>
                        <div className="p-3">
                          {policyDocs.length === 0 && uploadDocs.length === 0 ? (
                            <p className="text-xs text-slate-500">
                              {selected.estado === 'paid'
                                ? 'Sin PDF de póliza registrado.'
                                : 'Cuadro de póliza y expediente OCR aparecen tras pago/emisión.'}
                            </p>
                          ) : (
                            <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              {policyDocs.map((doc) => (
                                <li key={doc.key}>
                                  <DocLinkCard doc={doc} />
                                </li>
                              ))}
                              {uploadDocs.map((doc) => (
                                <li key={doc.key}>
                                  <DocLinkCard doc={doc} />
                                </li>
                              ))}
                            </ul>
                          )}
                          {(selected.paymentUrl || selected.paymentSid || selected.paymentExpiresAt) && (
                            <dl className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2 pt-3 mt-3 border-t border-slate-100 text-xs">
                              {selected.paymentUrl && (
                                <div className="sm:col-span-2 xl:col-span-3">
                                  <dt className="text-[9px] font-bold text-slate-400 uppercase mb-0.5">Checkout</dt>
                                  <dd>
                                    <a
                                      href={selected.paymentUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-1 text-indigo-700 font-semibold hover:underline"
                                    >
                                      Abrir link de pago
                                      <ExternalLink size={12} />
                                    </a>
                                  </dd>
                                </div>
                              )}
                              {selected.paymentExpiresAt && (
                                <div>
                                  <dt className="text-[9px] font-bold text-slate-400 uppercase mb-0.5">Expira</dt>
                                  <dd className="font-medium text-slate-800">{formatDate(selected.paymentExpiresAt)}</dd>
                                </div>
                              )}
                              {selected.paymentSid && (
                                <div>
                                  <dt className="text-[9px] font-bold text-slate-400 uppercase mb-0.5">SID</dt>
                                  <dd className="font-mono text-[10px] text-slate-700 break-all">{selected.paymentSid}</dd>
                                </div>
                              )}
                            </dl>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <details className="revision-card px-4 py-3 min-w-0">
                        <summary className="text-xs font-bold text-slate-600 uppercase tracking-wider cursor-pointer flex items-center gap-2">
                          <User size={14} />
                          Datos OCR de cédulas
                          <span className="ml-auto text-[10px] font-semibold text-slate-400 normal-case">
                            {ocrBlocks.length ? `${ocrBlocks.length} doc.` : 'Sin datos'}
                          </span>
                        </summary>
                        <div className="mt-3">
                          {ocrBlocks.length === 0 ? (
                            <p className="text-xs text-slate-500">Sin datos OCR en el snapshot.</p>
                          ) : (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                              {ocrBlocks.map((block) => (
                                <div key={block.key} className="rounded-lg border border-slate-100 bg-slate-50/50 p-2.5">
                                  <p className="text-[10px] font-bold text-slate-600 mb-1.5">{block.label}</p>
                                  <dl className="grid grid-cols-2 gap-x-2 gap-y-1">
                                    {Object.entries(block.ocr)
                                      .filter(([, v]) => v != null && String(v).trim())
                                      .slice(0, 8)
                                      .map(([k, v]) => (
                                        <div key={k}>
                                          <dt className="text-slate-400 uppercase text-[9px]">{k}</dt>
                                          <dd className="text-xs font-medium text-slate-800 break-words">{String(v)}</dd>
                                        </div>
                                      ))}
                                  </dl>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      </details>

                      <details className="revision-card px-4 py-3 min-w-0">
                        <summary
                          className="text-xs font-bold text-slate-500 hover:text-indigo-600 uppercase tracking-wider cursor-pointer"
                          onClick={() => setShowRawSnapshot((v) => !v)}
                        >
                          {showRawSnapshot ? 'Ocultar JSON' : 'Ver snapshot JSON'}
                        </summary>
                        {showRawSnapshot && (
                          <pre className="mt-2 max-h-48 overflow-auto text-[10px] bg-slate-50 rounded-lg p-2 text-slate-700">
                            {JSON.stringify(selected.snapshot, null, 2)}
                          </pre>
                        )}
                      </details>
                    </div>
                  </div>

                  <div className="lg:col-span-4 xl:col-span-3 min-w-0">
                    {selected.estado === 'pending' && (
                      <div className="hidden md:block md:sticky md:top-4">
                        <DecisionPanel
                          acting={acting}
                          rejectReason={rejectReason}
                          onRejectReason={setRejectReason}
                          onApprove={() => void approve(selected.id)}
                          onReject={() => void reject(selected.id)}
                        />
                      </div>
                    )}
                  </div>
                </div>

                {selected.estado === 'pending' && (
                  <div className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 backdrop-blur border-t border-slate-200 px-3 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-[0_-6px_24px_rgba(9,17,51,0.1)]">
                    <DecisionPanel
                      compact
                      acting={acting}
                      rejectReason={rejectReason}
                      onRejectReason={setRejectReason}
                      onApprove={() => void approve(selected.id)}
                      onReject={() => void reject(selected.id)}
                    />
                  </div>
                )}
              </div>
            )}
          </main>
      </div>
    </div>
  );
}
