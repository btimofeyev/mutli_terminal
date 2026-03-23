/**
 * Shared utility functions used by renderer.js and palette.js.
 */

export function toSlug(value) {
  return (value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function normalizePath(value) {
  let clean = String(value || "").trim();
  if (!clean) return "";
  clean = clean.replace(/\/+/g, "/");
  if (!clean.startsWith("/")) return "";
  if (clean.length > 1) clean = clean.replace(/\/+$/, "");
  return clean || "/";
}

export function basenameFromPath(value) {
  if (!value) return "";
  const clean = String(value).replace(/\/+$/, "");
  const parts = clean.split("/");
  return parts[parts.length - 1] || clean;
}

export function truncateMiddle(value, max = 42) {
  const text = String(value || "");
  if (text.length <= max) return text;
  const head = Math.floor((max - 1) / 2);
  const tail = Math.max(0, max - head - 1);
  return `${text.slice(0, head)}…${text.slice(text.length - tail)}`;
}

export function displaySessionName(name, max = 22) {
  return truncateMiddle(String(name || ""), max);
}

export function fuzzyScore(text, query) {
  if (!query) return 1;
  const t = text.toLowerCase();
  const q = query.toLowerCase();

  if (t.startsWith(q)) return 1100 - t.length;
  if (t.includes(q)) return 800 - t.length;

  let qi = 0;
  let score = 0;
  for (let i = 0; i < t.length && qi < q.length; i += 1) {
    if (t[i] === q[qi]) {
      score += 10;
      qi += 1;
    }
  }
  return qi === q.length ? score : -1;
}

export function relativeAge(ts) {
  const delta = Math.max(0, Date.now() - Number(ts || 0));
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (delta < minute) return "now";
  if (delta < hour) return `${Math.floor(delta / minute)}m`;
  if (delta < day) return `${Math.floor(delta / hour)}h`;
  return `${Math.floor(delta / day)}d`;
}

export function directoryDisplayName(pathValue) {
  const normalized = normalizePath(pathValue);
  if (normalized === "/") return "/";
  return basenameFromPath(normalized) || normalized;
}

export function shortenLabel(value, max = 10) {
  if (!value) return "";
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

export function parseCommandLines(value) {
  return String(value || "")
    .split(/[\r\n;]+/)
    .map((line) => line.trim())
    .filter(Boolean);
}
