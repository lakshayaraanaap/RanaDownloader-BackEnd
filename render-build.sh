#!/usr/bin/env bash
set -euo pipefail

echo "==> Installing system dependencies..."
apt-get update -qq && apt-get install -y -qq ffmpeg curl > /dev/null 2>&1

echo "==> Installing yt-dlp..."
curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp
chmod a+rx /usr/local/bin/yt-dlp

echo "==> Installing npm packages..."
npm install

echo "==> Installing Chromium for Puppeteer..."
npx puppeteer browsers install chrome

echo "==> Build complete."
