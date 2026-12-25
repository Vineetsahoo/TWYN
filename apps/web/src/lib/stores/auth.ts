import { create } from "zustand";
import { api, getAuthToken, setAuthToken, UNAUTHORIZED_EVENT } from "@/lib/api";
import type { User, UserRole } from "@/lib/types";

type Status = "checking" | "signed-out" | "signed-in";

interface AuthState {
  status: Status;
  user: User | null;
  init: () => Promise<void>;
  login: (username: string, password: string) => Promise<User>;
  /** Signs in with a token from single sign-on or a password change. */
  adoptToken: (token: string) => Promise<User>;
  /** Demo convenience: sign in again as the built-in user for a role. */
  switchRole: (role: UserRole) => Promise<void>;
  logout: () => void;
}

export const useAuth = create<AuthState>((set, get) => ({
  status: getAuthToken() ? "checking" : "signed-out",
  user: null,

  init: async () => {
    if (!getAuthToken()) return set({ status: "signed-out", user: null });
    try {
      const user = await api.auth.me();
      set({ status: "signed-in", user });
    } catch {
      setAuthToken(null);
      set({ status: "signed-out", user: null });
    }
  },

  login: async (username, password) => {
    const { accessToken } = await api.auth.login(username, password);
    setAuthToken(accessToken);
    const user = await api.auth.me();
    set({ status: "signed-in", user });
    return user;
  },

  adoptToken: async (token) => {
    setAuthToken(token);
    try {
      const user = await api.auth.me();
      set({ status: "signed-in", user });
      return user;
    } catch (e) {
      setAuthToken(null);
      set({ status: "signed-out", user: null });
      throw e;
    }
  },

  switchRole: async (role) => {
    await get().login(role, "demo-password");
  },

  logout: () => {
    api.auth.logout().catch(() => undefined);
    setAuthToken(null);
    set({ status: "signed-out", user: null });
  },
}));

window.addEventListener(UNAUTHORIZED_EVENT, () => {
  setAuthToken(null);
  useAuth.setState({ status: "signed-out", user: null });
});

export const can = {
  act: (u: User | null) => u?.role === "approver" || u?.role === "admin",
  admin: (u: User | null) => u?.role === "admin",
};
