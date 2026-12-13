import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useEventStore } from "@/lib/stores/eventStore";
import { getAuthToken } from "@/lib/api";

const WS_BASE_URL = import.meta.env.VITE_WS_URL || "ws://localhost:8000";

export function useWebSocket() {
  const queryClient = useQueryClient();
  const { setConnected, addEvent } = useEventStore();
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let isCancelled = false;

    function connect() {
      if (isCancelled) return;

      const token = getAuthToken();
      const wsUrl = `${WS_BASE_URL}/ws/live${token ? `?token=${token}` : ""}`;
      const socket = new WebSocket(wsUrl);
      wsRef.current = socket;

      socket.onopen = () => {
        if (!isCancelled) {
          setConnected(true);
        }
      };

      socket.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          addEvent(data);

          // Real-time cache invalidation for TanStack Query
          if (data.type?.startsWith("incident")) {
            queryClient.invalidateQueries({ queryKey: ["incidents"] });
          } else if (data.type?.startsWith("twin")) {
            queryClient.invalidateQueries({ queryKey: ["twin"] });
          } else if (data.type?.startsWith("decision")) {
            queryClient.invalidateQueries({ queryKey: ["decisions"] });
            queryClient.invalidateQueries({ queryKey: ["incidents"] });
          } else if (data.type?.startsWith("promotion")) {
            queryClient.invalidateQueries({ queryKey: ["promotions"] });
            queryClient.invalidateQueries({ queryKey: ["metrics"] });
          } else if (data.type?.startsWith("policy")) {
            queryClient.invalidateQueries({ queryKey: ["policies"] });
          }
        } catch {
          // Ignore unparsable payload
        }
      };

      socket.onclose = () => {
        if (!isCancelled) {
          setConnected(false);
          // Reconnect with backoff
          reconnectTimeoutRef.current = setTimeout(connect, 3000);
        }
      };

      socket.onerror = () => {
        socket.close();
      };
    }

    connect();

    return () => {
      isCancelled = true;
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current);
      }
      if (wsRef.current) {
        wsRef.current.close();
      }
    };
  }, [setConnected, addEvent, queryClient]);
}
