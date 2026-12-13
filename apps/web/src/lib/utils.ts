import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export const f2 = (n: number | undefined | null) => (n == null ? "—" : Number(n).toFixed(2));
export const f3 = (n: number | undefined | null) => (n == null ? "—" : Number(n).toFixed(3));

/** Minutes between an ISO timestamp and now. */
export const minutesSince = (iso: string, now = Date.now()) => (now - new Date(iso).getTime()) / 60000;

/** Compact age: "now", "11m", "3h", "2d". */
export function ago(iso: string, now = Date.now()) {
  const m = minutesSince(iso, now);
  if (m < 1) return "now";
  if (m < 60) return `${Math.round(m)}m`;
  if (m < 1440) return `${Math.round(m / 60)}h`;
  return `${Math.round(m / 1440)}d`;
}

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** "just now" or "11m ago". */
export const agoText = (iso: string, now = Date.now()) => {
  const a = ago(iso, now);
  return a === "now" ? "just now" : `${a} ago`;
};

export const clock = (iso?: string) => (iso ? new Date(iso) : new Date()).toTimeString().slice(0, 8);

export const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

/** Twin data freshness (seconds of lag) as a 0–1 score, matching the backend trust scorer. */
export const freshnessScore = (seconds: number) => Math.max(0, Math.min(1, 1 - seconds / 3600));

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
