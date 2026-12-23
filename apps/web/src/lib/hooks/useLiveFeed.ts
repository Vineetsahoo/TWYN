import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getAuthToken, UNAUTHORIZED_EVENT, WS_BASE_URL } from "@/lib/api";
import { useEvents } from "@/lib/stores/events";

/** Keeps a WebSocket open to /ws/live while signed in; refreshes affected queries on each event. */
export function useLiveFeed(enabled: boolean) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    const { setConnected, push } = useEvents.getState();
    let socket: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let closed = false;

    const connect = () => {
      const token = getAuthToken();
      if (!token) return;
      // The token travels as a subprotocol, not in the URL, so it stays out of access logs.
      socket = new WebSocket(`${WS_BASE_URL}/ws/live`, ["twyn.bearer", token]);
      socket.onopen = () => setConnected(true);
      socket.onmessage = (msg) => {
        let data: { type?: string; payload?: Record<string, unknown> };
        try {
          data = JSON.parse(msg.data);
        } catch {
          return;
        }
        if (!data.type || data.type === "pong") return;
        if (data.type !== "connection.established") push({ type: data.type, payload: data.payload ?? {} });
        const t = data.type;
        if (t.startsWith("twin")) qc.invalidateQueries({ queryKey: ["twin"] });
        if (t.startsWith("dry_run")) qc.invalidateQueries({ queryKey: ["twin"] });
        if (t.startsWith("incident") || t.startsWith("diagnosis") || t.startsWith("dry_run") || t.startsWith("decision") || t.startsWith("escalation") || t.startsWith("promotion")) {
          qc.invalidateQueries({ queryKey: ["incidents"] });
          qc.invalidateQueries({ queryKey: ["incident"] });
          qc.invalidateQueries({ queryKey: ["decisions"] });
          qc.invalidateQueries({ queryKey: ["promotions"] });
          qc.invalidateQueries({ queryKey: ["audit"] });
        }
        if (t.startsWith("policy")) qc.invalidateQueries({ queryKey: ["policy"] });
      };
      socket.onclose = (ev) => {
        // A socket from an earlier mount (route change, StrictMode) must not mark the newer one as down.
        if (closed) return;
        setConnected(false);
        // 4401: the server refused or ended this session (logged out, expired). Sign out instead of retrying.
        if (ev.code === 4401) {
          if (!closed) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
          return;
        }
        if (!closed) retry = setTimeout(connect, 3000);
      };
      socket.onerror = () => socket?.close();
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(retry);
      // Closing a socket that is still connecting logs a browser warning; close it once it opens instead.
      if (socket?.readyState === WebSocket.CONNECTING) socket.onopen = () => socket?.close();
      else socket?.close();
    };
  }, [enabled, qc]);
}
