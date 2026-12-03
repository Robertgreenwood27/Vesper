/**
 * Visitors who walk in from the Black Widow Museum's walkthrough arrive with
 * `?from=museum&return=<their doorway>`. Remember that address (for this tab,
 * so a reload keeps it) and offer a way back. Only the museum's own pages are
 * accepted, so the link can't be pointed somewhere else.
 */
const KEY = "vesper.museumReturn";
const MUSEUM_HOSTS = new Set(["blackwidowmuseum.vercel.app"]);

function isPrivateHost(host: string): boolean {
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  );
}

function accept(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const trusted = url.protocol === "https:" ? MUSEUM_HOSTS.has(url.hostname) || isPrivateHost(url.hostname) : isPrivateHost(url.hostname);
    return trusted && url.pathname.startsWith("/vr") ? url.toString() : null;
  } catch {
    return null;
  }
}

export function museumReturn(): string | null {
  const params = new URLSearchParams(location.search);
  if (params.get("from") === "museum") {
    const url = accept(params.get("return"));
    try {
      if (url) sessionStorage.setItem(KEY, url);
    } catch {
      // storage can be off; the link still works for this page view
    }
    if (url) return url;
  }
  try {
    return accept(sessionStorage.getItem(KEY));
  } catch {
    return null;
  }
}
