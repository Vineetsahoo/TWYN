import { create } from "zustand";
import { WebSocketEvent } from "@/lib/types";

interface LiveNotification {
  id: string;
  type: string;
  message: string;
  timestamp: string;
}

interface EventState {
  isConnected: boolean;
  events: WebSocketEvent[];
  notifications: LiveNotification[];
  latestTfs: number | null;
  setConnected: (connected: boolean) => void;
  addEvent: (event: WebSocketEvent) => void;
  dismissNotification: (id: string) => void;
  clearNotifications: () => void;
}

export const useEventStore = create<EventState>((set) => ({
  isConnected: false,
  events: [],
  notifications: [],
  latestTfs: null,

  setConnected: (connected: boolean) => set({ isConnected: connected }),

  addEvent: (event: WebSocketEvent) => {
    set((state) => {
      const updatedEvents = [event, ...state.events].slice(0, 100);

      // Extract high-level toast notification
      let notifMessage = "";
      if (event.type === "incident.created") {
        notifMessage = `New ${event.payload.severity} incident on ${event.payload.service}`;
      } else if (event.type === "decision.made") {
        notifMessage = `Decision: ${event.payload.verdict} (TFS ${event.payload.tfsAtDecision?.toFixed(2) || "0.00"})`;
      } else if (event.type === "promotion.applied") {
        notifMessage = `Promotion applied to production cluster`;
      } else if (event.type === "escalation.created") {
        notifMessage = `Incident escalated — human verification required`;
      }

      const newNotifications = notifMessage
        ? [
            {
              id: `notif-${Date.now()}-${Math.random().toString(36).substring(7)}`,
              type: event.type,
              message: notifMessage,
              timestamp: new Date().toLocaleTimeString(),
            },
            ...state.notifications,
          ].slice(0, 10)
        : state.notifications;

      const newTfs =
        event.type === "twin.tfs_updated" && event.payload.tfs !== undefined
          ? event.payload.tfs
          : state.latestTfs;

      return {
        events: updatedEvents,
        notifications: newNotifications,
        latestTfs: newTfs,
      };
    });
  },

  dismissNotification: (id: string) =>
    set((state) => ({
      notifications: state.notifications.filter((n) => n.id !== id),
    })),

  clearNotifications: () => set({ notifications: [] }),
}));
