import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '../../components/ui/Button';
import { Textarea } from '../../components/ui/FormField';

interface Props {
  initialValue: string;
  onClose: () => void;
  onConfirm: (observacion: string) => void;
}

export function ObservacionModal({ initialValue, onClose, onConfirm }: Props) {
  const [value, setValue] = useState(initialValue.slice(0, 255));
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
    return () => dialog.current?.close();
  }, []);

  return createPortal(
    <dialog ref={dialog} onCancel={onClose} aria-labelledby="observacion-title"
      className="m-auto w-[calc(100%-2rem)] max-w-xl rounded-2xl bg-white p-6 shadow-2xl backdrop:bg-slate-950/60">
      <h2 id="observacion-title" className="text-lg font-bold text-slate-900">Observaciones de la emisión (opcional)</h2>
      <p className="mt-2 text-sm text-slate-600">Esta observación es de uso interno para el equipo técnico y no aparece en el cuadro póliza.</p>
      <label htmlFor="observacion" className="mt-5 block text-sm font-semibold">Observación</label>
      <Textarea id="observacion" autoFocus rows={5} maxLength={255} value={value}
        onChange={event => setValue(event.target.value)}
        placeholder="Ingrese una observación sobre la emisión (opcional)..." />
      <p className="mt-1 text-right text-xs text-slate-500">{value.length} / 255</p>
      <div className="mt-6 flex flex-wrap justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>Cancelar</Button>
        <Button variant="secondary" onClick={() => onConfirm('')}>Omitir y continuar</Button>
        <Button onClick={() => onConfirm(value.trim().slice(0, 255))}>Guardar y continuar</Button>
      </div>
    </dialog>, document.body,
  );
}
