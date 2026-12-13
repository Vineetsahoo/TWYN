import { create } from "zustand";
import type { WebSocketEvent } from "@/lib/types";

export interface LiveEvent extends WebSocketEvent {
  id: number;
  at: string;
}

interface EventState {
  connected: boolean;
  events: LiveEvent[];
  setConnected: (c: boolean) => void;
  push: (e: WebSocketEvent) => void;
}

let seq = 0;

export const useEvents = create<EventState>((set) => ({
  connected: false,
  events: [],
  setConnected: (connected) => set({ connected }),
  push: (e) =>
    set((s) => ({ events: [{ ...e, id: ++seq, at: new Date().toISOString() }, ...s.events].slice(0, 100) })),
}));
