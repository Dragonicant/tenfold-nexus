// Sends this page's uncaught errors to the server (POST /client-error), where they show up on /admin
// and in its health report -- so a crash a player hits (like a button that silently does nothing)
// is seen without anyone having to describe it. Loaded first, before every other script on the page.
// At most MAX_REPORTS per page load, each distinct error once; the server truncates and rate-limits.
(() => {
  const MAX_REPORTS = 5;
  const sent = new Set();
  function report(message, source, stack) {
    const key = `${message}|${source}`;
    if (sent.has(key) || sent.size >= MAX_REPORTS) return;
    sent.add(key);
    let token = null;
    try { token = localStorage.getItem("pbbg_token"); } catch { /* storage blocked -- report without it */ }
    try {
      fetch("/client-error", {
        method: "POST", keepalive: true,
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ message: String(message || "").slice(0, 500), source: String(source || "").slice(0, 300), stack: String(stack || "").slice(0, 2000), page: location.pathname }),
      }).catch(() => {});
    } catch { /* never let reporting throw */ }
  }
  window.addEventListener("error", (e) => {
    const where = e.filename ? `${e.filename.replace(location.origin, "")}:${e.lineno}:${e.colno}` : "";
    report(e.message, where, e.error && e.error.stack);
  });
  window.addEventListener("unhandledrejection", (e) => {
    const r = e.reason;
    report(r && r.message ? r.message : String(r), "unhandled promise rejection", r && r.stack);
  });
})();
