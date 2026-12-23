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
    const apply = () => {
      document.documentElement.dataset.theme = theme;
    };
    // Cross-fade the whole page where the browser supports view transitions.
    const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (doc.startViewTransition && !reduced) doc.startViewTransition(apply);
    else apply();
    try {
      localStorage.setItem(KEY, JSON.stringify(theme));
    } catch {
      /* storage unavailable */
    }
    set({ theme });
  },
}));
