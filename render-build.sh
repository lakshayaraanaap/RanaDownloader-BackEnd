#!/usr/bin/env bash
set -euo pipefail

echo "==> Creating bin directory..."
mkdir -p bin

echo "==> Installing yt-dlp..."
curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o bin/yt-dlp
chmod a+rx bin/yt-dlp

echo "==> Installing npm packages..."
npm install

echo "==> Installing Chromium for Puppeteer..."
export PUPPETEER_CACHE_DIR=/opt/render/project/src/.cache/puppeteer
npx puppeteer browsers install chrome

echo "==> Build complete."
