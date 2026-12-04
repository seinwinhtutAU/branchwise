/**
 * Local date and time formatting utilities.
 * Ensures all dates and times use the device's actual local timezone,
 * avoiding UTC date truncation issues.
 */

export function getLocalTodayString(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function getLocalYesterdayString(d: Date = new Date()): string {
  const yesterday = new Date(d);
  yesterday.setDate(yesterday.getDate() - 1);
  return getLocalTodayString(yesterday);
}

export function getLocalTimeString(d: Date = new Date()): string {
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function isValidDateString(value: string | null | undefined): boolean {
  if (!value || typeof value !== "string") return false;
  const trimmed = value.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return false;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const parsed = new Date(y, m - 1, d);
  return (
    parsed.getFullYear() === y &&
    parsed.getMonth() === m - 1 &&
    parsed.getDate() === d
  );
}

export function shiftDateString(dateStr: string, deltaDays: number): string | null {
  if (!isValidDateString(dateStr)) return null;
  const [y, m, d] = dateStr.trim().split("-").map(Number);
  const shifted = new Date(y, m - 1, d + deltaDays);
  return getLocalTodayString(shifted);
}

/**
 * 1-Hour TTL Cache helper for drafts (Cart, Stock In, and uploaded photos).
 * Automatically discards drafts that are older than 1 hour.
 */
export const DRAFT_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

export function loadValidDraft<T>(storageKey: string, maxAgeMs = DRAFT_CACHE_TTL_MS): T | null {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      const savedTime = Number(parsed.updatedAt || parsed.savedAt || 0);
      if (savedTime && Date.now() - savedTime > maxAgeMs) {
        localStorage.removeItem(storageKey);
        return null;
      }
      return parsed as T;
    }
  } catch (e) {
    console.warn(`Failed to read draft for ${storageKey}`, e);
  }
  return null;
}
