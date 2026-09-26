// Refuses links in player-written text other players see (chat, character and team names). Nothing
// in the game renders player text as a clickable link, so the risk is a URL someone copies into
// their browser -- phishing, "free coins" scams, Discord invite spam. We don't try to judge which
// links are safe: a link, however written, is refused. tenfold.nexus itself is allowed.
//
// Caught: a scheme (http://, https://, ftp://), "www.", or a bare domain -- name, dot, a common or
// scam-favored top-level domain -- including the usual dodges ("site . com", "site(dot)com",
// "site[.]com"). A plain sentence with a full stop ("gg. rematch?") has a space after the dot and
// no domain-like word, so it's unaffected.
const TLDS = [
  "com", "net", "org", "io", "gg", "xyz", "ru", "co", "app", "dev", "info", "biz", "tk", "ly", "link",
  "site", "online", "shop", "store", "top", "club", "live", "tv", "uk", "de", "fr", "cc", "ml", "ga",
  "cf", "gq", "pw", "click", "win", "vip", "icu", "fun", "cn", "su", "ws", "gift", "gifts", "zip", "mov",
];
const SCHEME_RE = /\b(?:https?|ftp):\/\/|\bwww\./i;
const DOMAIN_RE = new RegExp(`\\b[a-z0-9][a-z0-9-]*\\.(?:${TLDS.join("|")})\\b`, "i");
const ALLOWED_RE = /\btenfold\.nexus\b/gi;

function containsLink(text) {
  if (typeof text !== "string" || !text) return false;
  // Undo the usual obfuscations first: spaces around a dot, "(dot)" / "[dot]" / "[.]" / "(.)".
  const normalized = text
    .replace(ALLOWED_RE, "")
    .replace(/\s*[([{]\s*(?:dot|\.)\s*[)\]}]\s*/gi, ".")
    .replace(/\s+\.\s*(?=[a-z])/gi, ".")
    .replace(/\.\s+(?=(?:[a-z]{2,6})\b)/gi, (m, offset, s) => {
      // "site. com" -> "site.com" only when what follows is a known TLD, so "gg. rematch" stays a sentence.
      const next = s.slice(offset + m.length).match(/^[a-z]+/i);
      return next && TLDS.includes(next[0].toLowerCase()) ? "." : m;
    });
  return SCHEME_RE.test(normalized) || DOMAIN_RE.test(normalized);
}

module.exports = { containsLink, LINK_TLDS: TLDS };
