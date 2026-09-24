// Unique usernames for test accounts. Signup only accepts 3-20 characters of letters, digits, _
// and - (see usernameError in index.js), so a raw 13-digit Date.now() suffix no longer fits.
// uid() is 8 characters: the low 5 base-36 digits of the time plus 3 random ones.
function uid() {
  return Date.now().toString(36).slice(-5) + Math.random().toString(36).slice(2, 5).padEnd(3, "0");
}
// prefix_uid, with the prefix trimmed so the whole name stays within 20 characters.
function testName(prefix) {
  return `${prefix.slice(0, 11)}_${uid()}`;
}

module.exports = { uid, testName };
