import { create } from "zustand";

export type Theme = "light" | "dark";
const KEY = "twyn-theme";

const initial = (): Theme => {
  const t = document.documentElement.dataset.theme;
  return t === "dark" ? "dark" : "light";
};

export const useTheme = create<{ theme: Theme; toggle: () => void }>((set, get) => ({
  theme: initial(),
  toggle: () => {
    const theme: Theme = get().theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(KEY, JSON.stringify(theme));
    } catch {
      /* storage unavailable */
    }
    set({ theme });
  },
}));
