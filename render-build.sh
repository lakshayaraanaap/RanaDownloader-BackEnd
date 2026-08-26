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

echo "==> Installing yt-dlp PO Token provider plugin..."
PLUGIN_DIR="yt-dlp-plugins"
mkdir -p "$PLUGIN_DIR"
curl -L https://github.com/Brainicism/bgutil-ytdlp-pot-provider/releases/latest/download/bgutil-ytdlp-pot-provider.zip -o /tmp/pot-provider.zip
unzip -o /tmp/pot-provider.zip -d "$PLUGIN_DIR"
rm /tmp/pot-provider.zip

echo "==> Cloning bgutil PO Token server..."
if [ ! -d bgutil-ytdlp-pot-provider ]; then
  git clone --depth 1 https://github.com/Brainicism/bgutil-ytdlp-pot-provider.git
fi
cd bgutil-ytdlp-pot-provider/server
npm install --production
npx tsc
cd ../..

echo "==> Installing npm packages..."
npm install

echo "==> Installing Chromium for Puppeteer..."
export PUPPETEER_CACHE_DIR=/opt/render/project/src/.cache/puppeteer
npx puppeteer browsers install chrome 2>&1 || echo "    Puppeteer install failed, trying find..."

echo "==> Linking Chrome to bin/..."
CHROME_PATH=$(find "$PUPPETEER_CACHE_DIR" -name "chrome" -type f 2>/dev/null | head -1 || true)
if [ -n "$CHROME_PATH" ] && [ -f "$CHROME_PATH" ]; then
  ln -sf "$CHROME_PATH" bin/chrome
  echo "    Chrome linked: $CHROME_PATH -> bin/chrome"
else
  echo "    Chrome binary not found. Headless browser features will be unavailable."
fi

echo "==> Build complete."
