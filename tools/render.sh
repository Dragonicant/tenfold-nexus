#!/bin/bash
set -e
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(dirname "$SCRIPT_DIR")"
"$REPO_ROOT/node_modules/.bin/babel" --presets @babel/preset-env,@babel/preset-react \
  "$REPO_ROOT/game/battle-prototype.jsx" -o "$REPO_ROOT/tests/render_target.js"
