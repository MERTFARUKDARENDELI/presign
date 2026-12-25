/**
 * Links that tell a page what to look at: /verify#q=…, /transaction#input=…. A browser never sends the part after the #
 * to the server, so addresses and transactions stay out of its request logs (audit 2026-12-25, AUD-10). Links made
 * before that carry the same names in the query (/verify?q=…) and still work.
 */

/**
 * Calls `open` with the link this page was opened with, and with any later one followed in the same tab. The address is
 * cleared first: the page writes back what may stay there (`keepInAddress`).
 */
export function onPageLink(names: readonly string[], open: (params: URLSearchParams) => void): () => void {
  const read = () => {
    const { hash, search, pathname } = window.location;
    const params = [hash.slice(1), search].map((s) => new URLSearchParams(s)).find((p) => names.some((n) => p.has(n)));
    if (!params) return; // no link, or a jump to a section of the page
    window.history.replaceState(null, "", pathname);
    open(params);
  };
  // Deferred, so an effect that is undone at once (React's strict mode) does not use the link up.
  const first = setTimeout(read);
  window.addEventListener("hashchange", read);
  return () => {
    clearTimeout(first);
    window.removeEventListener("hashchange", read);
  };
}

/** Shows `value` in the address, after the #, for reloading and sharing; null leaves only the page's path. */
export function keepInAddress(name: string, value: string | null): void {
  window.history.replaceState(null, "", window.location.pathname + (value ? `#${new URLSearchParams({ [name]: value })}` : ""));
}
