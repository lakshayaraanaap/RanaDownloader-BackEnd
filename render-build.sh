#!/usr/bin/env bash
set -euo pipefail

echo "==> Creating bin directory..."
mkdir -p bin

echo "==> Installing yt-dlp..."
curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o bin/yt-dlp
chmod a+rx bin/yt-dlp

echo "==> Installing ffmpeg + ffprobe..."
curl -L https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linux64-gpl.tar.xz -o /tmp/ffmpeg.tar.xz
tar -xf /tmp/ffmpeg.tar.xz -C /tmp
cp /tmp/ffmpeg-master-latest-linux64-gpl/bin/ffmpeg bin/ffmpeg
cp /tmp/ffmpeg-master-latest-linux64-gpl/bin/ffprobe bin/ffprobe
chmod a+rx bin/ffmpeg bin/ffprobe
rm -rf /tmp/ffmpeg-master-latest-linux64-gpl /tmp/ffmpeg.tar.xz

echo "==> Installing npm packages..."
npm install

echo "==> Installing Chromium for Puppeteer..."
export PUPPETEER_CACHE_DIR=/opt/render/project/src/.cache/puppeteer
npx puppeteer browsers install chrome

echo "==> Linking Chrome to bin/..."
CHROME_PATH=$(node -e "try{console.log(require('puppeteer').executablePath())}catch{}" 2>/dev/null || true)
if [ -n "$CHROME_PATH" ] && [ -f "$CHROME_PATH" ]; then
  ln -sf "$CHROME_PATH" bin/chrome
  echo "    Chrome linked: $CHROME_PATH -> bin/chrome"
else
  echo "    Warning: Could not locate Chrome binary for symlink"
fi

echo "==> Build complete."
