#!/data/data/com.termux/files/usr/bin/bash
set -euo pipefail

cd "$(dirname "$0")"

if [ ! -f .env ]; then
  echo "Missing whatsapp-bridge/.env. Copy .env.example to .env and fill secrets locally first."
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. In Termux run: pkg update && pkg install nodejs-lts git"
  exit 1
fi

if command -v termux-wake-lock >/dev/null 2>&1; then
  termux-wake-lock || true
fi

npm install --omit=dev --ignore-scripts
exec node src/index.js
