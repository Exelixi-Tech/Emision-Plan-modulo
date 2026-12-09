import { PolicyEmitError } from '../../lib/api';
import { toast } from '../../store/toastStore';

/** Aviso cuando la validación o la solicitud de personas no deja continuar (póliza vigente, rechazo del cuestionario…). */
export function toastPersonasBlocked(err: unknown) {
  const code = err instanceof PolicyEmitError ? err.code : '';
  const msg =
    err instanceof Error
      ? err.message
      : 'Ya existe una póliza activa para este asegurado.';
  if (code === 'PERSONAS_DUPLICATE' || /póliza vigente|mismo asegurado/i.test(msg)) {
    toast.warning(
      'Póliza vigente',
      'Este asegurado ya tiene una póliza activa. No se envía al técnico ni se continúa al pago.',
      8000,
    );
    return;
  }
  if (code === 'HEALTH_BLOCKED') {
    toast.warning(
      'Cuestionario de salud',
      msg || 'Según tus respuestas, la solicitud no puede continuar en línea.',
      9000,
    );
    return;
  }
  if (
    code === 'INVALID_COMBINADO_PLAN' ||
    code === 'MISSING_COMBINADO_PROVEEDOR' ||
    code === 'INVALID_COMBINADO_PROVEEDOR'
  ) {
    toast.error(
      'Plan o proveedor no válido',
      msg || 'El plan o el proveedor seleccionado no corresponde a Combinado Familiar. Recarga la selección e intenta de nuevo.',
      8000,
    );
    return;
  }
  if (code === 'COMBINADO_VALIDATION_UNAVAILABLE') {
    toast.error(
      'No se pudo validar la selección',
      msg || 'El servicio de validación no está disponible en este momento. Intenta nuevamente.',
      8000,
    );
    return;
  }
  toast.error('No se puede continuar', msg);
}
