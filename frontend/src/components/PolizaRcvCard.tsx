import { ExternalLink } from 'lucide-react';
import type { PolizaRcv } from '../types';

/** Segunda póliza (RCV emitido aparte): número, recibo, estado del cobro y cuadro PDF. */
export function PolizaRcvCard({ poliza }: { poliza: PolizaRcv }) {
  const cobrado = poliza.cobro?.estado === 'cobrado';
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 text-left space-y-2">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <p className="text-[0.6rem] font-bold text-slate-500 uppercase tracking-widest">Póliza RCV</p>
        {poliza.cobro ? (
          <span
            className={`text-[0.6rem] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full ring-1 ${
              cobrado ? 'text-emerald-700 bg-emerald-50 ring-emerald-200' : 'text-amber-700 bg-amber-50 ring-amber-200'
            }`}
          >
            {cobrado ? 'Recibo cobrado' : 'Recibo pendiente de cobro'}
          </span>
        ) : null}
      </div>
      <p className="font-mono font-bold text-lg text-slate-900 break-all">{poliza.cnpoliza}</p>
      {poliza.cnrecibo ? (
        <p className="text-xs text-slate-500">
          Recibo <span className="font-mono text-slate-800">{poliza.cnrecibo}</span>
        </p>
      ) : null}
      <div className="flex gap-4 flex-wrap">
        {poliza.urlpoliza ? (
          <a
            href={poliza.urlpoliza}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-600 hover:text-indigo-800 hover:underline"
          >
            <ExternalLink size={12} /> Ver póliza RCV
          </a>
        ) : null}
        {poliza.url_ingreso_caja ? (
          <a
            href={poliza.url_ingreso_caja}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-600 hover:text-emerald-800 hover:underline"
          >
            <ExternalLink size={12} /> Ingreso de caja RCV
          </a>
        ) : null}
      </div>
    </div>
  );
}
