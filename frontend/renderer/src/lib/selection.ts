/**
 * Returns true when the user has an active non-empty text selection.
 * Clickable rows/cards/links use this so dragging to copy a voucher number
 * or product code does not accidentally trigger row navigation.
 */
export function hasTextSelection(): boolean {
  if (typeof window === "undefined" || typeof window.getSelection !== "function") {
    return false;
  }
  return Boolean(window.getSelection()?.toString().trim());
}
