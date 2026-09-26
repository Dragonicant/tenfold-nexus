// Leak guard: every file the server hands to browsers (public/ and admin.html) is scanned for anything
// secret-shaped -- a leak there ships to every player, comments included. Run by tests/tests.js; also
// runnable alone: node tests/leak_guard.js
//
// Rules: a local file path, a secret/env name WITH a value, a long random-looking key, an email
// address (other than the public privacy contact), an IP address, a localhost port, a .env / .token_secret
// / database file name, or the prod setup's internal names. Each hit names the file, line and rule.
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const ALLOWED_EMAILS = new Set(["privacy@tenfold.nexus"]);
const RULES = [
  { name: "local file path", re: /\b[A-Za-z]:\\\\?(?:Users|Documents and Settings)\\|\/(?:home|Users)\/[A-Za-z0-9_.-]+\// },
  { name: "secret or env name with a value", re: /\b(?:TOKEN_SECRET|ADMIN_TOKEN|API_KEY|SECRET_KEY|PRIVATE_KEY|PASSWORD)\s*[=:]\s*["'`]?[A-Za-z0-9+/_\-]{8,}/ },
  // Embedded images (data: URIs, .svg drawing paths) are random-looking by nature -- skipped for this rule.
  { name: "long random-looking key", skipImages: true, re: /\b[a-f0-9]{32,}\b|\b(?=[A-Za-z0-9_-]{40,}\b)(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*[a-z])[A-Za-z0-9_-]{40,}\b/ },
  { name: "email address", re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z0-9.-]+/g, allow: (m) => ALLOWED_EMAILS.has(m.toLowerCase()) },
  { name: "IP address", re: /\b(?:\d{1,3}\.){3}\d{1,3}\b/ },
  { name: "localhost port", re: /\blocalhost:\d{2,5}\b/ },
  { name: "secret or database file name", re: /(?:^|[^A-Za-z0-9_])\.env(?:\.[a-z]+)?\b|\.token_secret\b|\bgame\.db\b/ },
  { name: "internal prod name", re: /\btenfold-prod\b|\btenfold-gateway\b|\btenfold-tunnel\b|\bcloudflared\b|\bpm2\b/ },
];

function servedFiles() {
  const pub = fs.readdirSync(path.join(ROOT, "public"))
    .filter((f) => /\.(js|html|css|json|txt|md|svg)$/i.test(f))
    .map((f) => path.join("public", f));
  return [...pub, "admin.html"];
}

function scan() {
  return servedFiles().flatMap((rel) => scanText(rel, fs.readFileSync(path.join(ROOT, rel), "utf8")));
}

// One file's worth of text -> its hits (also used by tests/tests.js to prove each rule fires).
function scanText(rel, text) {
  const hits = [];
  {
    const lines = text.split("\n");
    const isImage = /\.svg$/i.test(rel);
    lines.forEach((rawLine, i) => {
      for (const rule of RULES) {
        if (rule.skipImages && isImage) continue;
        const line = rule.skipImages ? rawLine.replace(/data:[a-z]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi, "") : rawLine;
        const re = new RegExp(rule.re.source, rule.re.flags.includes("g") ? rule.re.flags : rule.re.flags + "g");
        for (const m of line.matchAll(re)) {
          if (rule.allow && rule.allow(m[0])) continue;
          hits.push(`${rel}:${i + 1} [${rule.name}] ${rawLine.trim().slice(0, 120)}`);
        }
      }
    });
  }
  return hits;
}

module.exports = { scan, scanText, servedFiles };

if (require.main === module) {
  const hits = scan();
  console.log(hits.length ? hits.join("\n") : `No leaks in ${servedFiles().length} served files.`);
  process.exitCode = hits.length ? 1 : 0;
}
