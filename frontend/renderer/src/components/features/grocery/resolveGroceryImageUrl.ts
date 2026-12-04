import { apiBaseUrl } from "@renderer/lib/auth";

export function resolveGroceryImageUrl(url?: string | null): string {
  if (!url) return "";
  if (
    url.startsWith("data:") ||
    url.startsWith("blob:") ||
    url.startsWith("http://") ||
    url.startsWith("https://")
  ) {
    return url;
  }
  const base = apiBaseUrl.replace(/\/+$/, "");
  const normalizedPath = url.startsWith("/") ? url : `/api/grocery/images/products/${url}`;
  return `${base}${normalizedPath}`;
}
