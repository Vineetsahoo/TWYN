import { create } from "zustand";
import { User } from "@/lib/types";
import { api, setAuthToken, getAuthToken } from "@/lib/api";

interface AuthState {
  user: User | null;
  token: string | null;
  isLoading: boolean;
  error: string | null;
  login: (username: string) => Promise<void>;
  logout: () => void;
  initialize: () => Promise<void>;
}

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  token: getAuthToken(),
  isLoading: true,
  error: null,

  initialize: async () => {
    const token = getAuthToken();
    if (!token) {
      // Auto login as admin for instant demo usability
      try {
        const res = await api.auth.login("admin");
        setAuthToken(res.accessToken);
        const me = await api.auth.me();
        set({ user: me, token: res.accessToken, isLoading: false });
      } catch (err: any) {
        set({ isLoading: false, error: err.message });
      }
      return;
    }

    try {
      const me = await api.auth.me();
      set({ user: me, token, isLoading: false });
    } catch {
      setAuthToken(null);
      set({ user: null, token: null, isLoading: false });
    }
  },

  login: async (username: string) => {
    set({ isLoading: true, error: null });
    try {
      const res = await api.auth.login(username);
      setAuthToken(res.accessToken);
      const me = await api.auth.me();
      set({ user: me, token: res.accessToken, isLoading: false });
    } catch (err: any) {
      set({ isLoading: false, error: err.message });
    }
  },

  logout: () => {
    setAuthToken(null);
    set({ user: null, token: null });
  },
}));
