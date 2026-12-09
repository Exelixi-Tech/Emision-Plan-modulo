import { create } from 'zustand';

export interface WhatsappConfirmRequest {
  initialPhone: string;
  insuredName: string;
  isRegenerate: boolean;
}

interface WhatsappConfirmState {
  open: boolean;
  request: WhatsappConfirmRequest | null;
  resolver: ((confirmedNormalizedPhone: string | null) => void) | null;
  ask: (request: WhatsappConfirmRequest) => Promise<string | null>;
  accept: (normalizedPhone: string) => void;
  cancel: () => void;
}

export const useWhatsappConfirmStore = create<WhatsappConfirmState>((set, get) => ({
  open: false,
  request: null,
  resolver: null,

  ask: (request) => {
    const prev = get().resolver;
    if (prev) prev(null);
    return new Promise<string | null>((resolve) => {
      set({
        open: true,
        request,
        resolver: resolve,
      });
    });
  },

  accept: (normalizedPhone) => {
    const resolve = get().resolver;
    set({ open: false, request: null, resolver: null });
    if (resolve) resolve(normalizedPhone);
  },

  cancel: () => {
    const resolve = get().resolver;
    set({ open: false, request: null, resolver: null });
    if (resolve) resolve(null);
  },
}));

export function confirmWhatsappPhone(request: WhatsappConfirmRequest): Promise<string | null> {
  return useWhatsappConfirmStore.getState().ask(request);
}
