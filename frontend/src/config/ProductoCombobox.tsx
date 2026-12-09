import { useEffect, useMemo, useRef, useState } from 'react';
import { VALOR_OTRO, VALOR_TODOS, buscarProductos, type OpcionProducto } from './scoringProductos';

interface Props {
  opciones: OpcionProducto[];
  /** Código elegido: '' (nada), '*', VALOR_OTRO o un cproducto. */
  value: string;
  onChange: (value: string) => void;
  className?: string;
  cargando?: boolean;
}

/** Un solo campo: al hacer clic muestra todos los productos; al escribir filtra por nombre o código. */
export default function ProductoCombobox({ opciones, value, onChange, className = '', cargando }: Props) {
  const [abierto, setAbierto] = useState(false);
  const [texto, setTexto] = useState('');
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!abierto) return;
    const cerrar = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setAbierto(false);
    };
    document.addEventListener('mousedown', cerrar);
    return () => document.removeEventListener('mousedown', cerrar);
  }, [abierto]);

  const lista = useMemo(() => buscarProductos(opciones, texto), [opciones, texto]);
  const todos = opciones.find((o) => o.value === VALOR_TODOS);
  const elegido = opciones.find((o) => o.value === value);
  const mostrado = abierto
    ? texto
    : value === VALOR_OTRO ? 'Otro código…' : (elegido?.label ?? '');

  const elegir = (v: string) => {
    onChange(v);
    setTexto('');
    setAbierto(false);
  };
  const item = 'block w-full text-left px-3 py-1.5 text-xs hover:bg-indigo-50';

  return (
    <div className="relative" ref={ref} style={{ minWidth: 320 }}>
      <input
        className={className}
        style={{ width: '100%' }}
        role="combobox"
        aria-expanded={abierto}
        aria-label="Producto (código o nombre)"
        placeholder={cargando ? 'Cargando productos…' : 'Haz clic o escribe para buscar un producto'}
        value={mostrado}
        onFocus={() => setAbierto(true)}
        onClick={() => setAbierto(true)}
        onChange={(e) => { setTexto(e.target.value); setAbierto(true); }}
        onKeyDown={(e) => { if (e.key === 'Escape') setAbierto(false); }}
      />
      {abierto && (
        <div
          role="listbox"
          className="absolute z-30 mt-1 w-full max-h-72 overflow-auto rounded-xl border border-slate-200 bg-white shadow-lg py-1"
        >
          {lista.map((o) => (
            <button
              type="button"
              role="option"
              aria-selected={o.value === value}
              key={o.value}
              className={`${item} ${o.value === value ? 'bg-indigo-50 font-bold' : ''}`}
              onClick={() => elegir(o.value)}
            >
              {o.label}
            </button>
          ))}
          {lista.length === 0 && (
            <p className="px-3 py-2 text-xs text-slate-500">
              {`Ningún producto coincide con "${texto.trim()}". El cuestionario de salud aplica a productos de personas.`}
            </p>
          )}
          {todos && (
            <button type="button" role="option" aria-selected={value === VALOR_TODOS} className={`${item} border-t border-slate-100`} onClick={() => elegir(VALOR_TODOS)}>
              {todos.label}
            </button>
          )}
          <button type="button" role="option" aria-selected={value === VALOR_OTRO} className={item} onClick={() => elegir(VALOR_OTRO)}>
            Otro código…
          </button>
        </div>
      )}
    </div>
  );
}
