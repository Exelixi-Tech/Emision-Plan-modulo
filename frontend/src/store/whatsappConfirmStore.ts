import { create } from 'zustand';

export interface WhatsappConfirmRequest {
  initialPhone: string;
  initialEmail?: string;
  insuredName: string;
  isRegenerate: boolean;
}

export interface WhatsappConfirmResult {
  phone: string;
  email: string;
}

interface WhatsappConfirmState {
  open: boolean;
  request: WhatsappConfirmRequest | null;
  resolver: ((confirmed: WhatsappConfirmResult | null) => void) | null;
  ask: (request: WhatsappConfirmRequest) => Promise<WhatsappConfirmResult | null>;
  accept: (confirmed: WhatsappConfirmResult) => void;
  cancel: () => void;
}

export const useWhatsappConfirmStore = create<WhatsappConfirmState>((set, get) => ({
  open: false,
  request: null,
  resolver: null,

  ask: (request) => {
    const prev = get().resolver;
    if (prev) prev(null);
    return new Promise<WhatsappConfirmResult | null>((resolve) => {
      set({
        open: true,
        request,
        resolver: resolve,
      });
    });
  },

  accept: (confirmed) => {
    const resolve = get().resolver;
    set({ open: false, request: null, resolver: null });
    if (resolve) resolve(confirmed);
  },

  cancel: () => {
    const resolve = get().resolver;
    set({ open: false, request: null, resolver: null });
    if (resolve) resolve(null);
  },
}));

export function confirmWhatsappPhone(request: WhatsappConfirmRequest): Promise<WhatsappConfirmResult | null> {
  return useWhatsappConfirmStore.getState().ask(request);
}
