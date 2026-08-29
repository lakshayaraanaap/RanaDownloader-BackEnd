#!/usr/bin/env bash
set -euo pipefail

echo "==> Creating bin directory..."
mkdir -p bin

fail_if_missing() {
  if [ ! -x "$1" ]; then
    echo "FATAL: $2 is required but not present at $1" >&2
    exit 1
  fi
}

echo "==> Installing yt-dlp..."
curl -fsSL --retry 3 --retry-delay 2 https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o bin/yt-dlp
chmod a+rx bin/yt-dlp

echo "==> Installing ffmpeg + ffprobe..."
curl -fsSL --retry 3 --retry-delay 2 https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linux64-gpl.tar.xz -o /tmp/ffmpeg.tar.xz
tar -xf /tmp/ffmpeg.tar.xz -C /tmp
cp /tmp/ffmpeg-master-latest-linux64-gpl/bin/ffmpeg bin/ffmpeg
cp /tmp/ffmpeg-master-latest-linux64-gpl/bin/ffprobe bin/ffprobe
chmod a+rx bin/ffmpeg bin/ffprobe
rm -rf /tmp/ffmpeg-master-latest-linux64-gpl /tmp/ffmpeg.tar.xz
fail_if_missing bin/ffmpeg "ffmpeg"
fail_if_missing bin/ffprobe "ffprobe"
fail_if_missing bin/yt-dlp "yt-dlp"

echo "==> Installing yt-dlp PO Token provider plugin..."
PLUGIN_DIR="yt-dlp-plugins"
mkdir -p "$PLUGIN_DIR"
curl -fsSL --retry 3 --retry-delay 2 https://github.com/Brainicism/bgutil-ytdlp-pot-provider/releases/latest/download/bgutil-ytdlp-pot-provider.zip -o /tmp/pot-provider.zip
unzip -o /tmp/pot-provider.zip -d "$PLUGIN_DIR"
rm -f /tmp/pot-provider.zip

echo "==> Installing npm packages (reproducible)..."
if npm ci >/dev/null 2>&1; then
  echo "    npm ci OK"
else
  echo "    npm ci failed, falling back to npm install"
  npm install
fi

echo "==> Runtime libraries for Chromium (best effort, non-fatal)..."
if command -v apt-get >/dev/null 2>&1; then
  # Puppeteer downloads the Chrome binary but NOT its OS dependencies. Without
  # these, every page launch aborts with "error while loading shared libraries".
  apt-get update -qq >/dev/null 2>&1 || true
  apt-get install -y -qq --no-install-recommends \
    libnss3 libnspr4 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 \
    libxkbcommon0 libatspi2.0-0 libxcomposite1 libxdamage1 libxfixes3 \
    libxrandr2 libgbm1 libasound2 libpango-1.0-0 libcairo2 fonts-liberation \
    >/dev/null 2>&1 || echo "    apt install of Chromium libs failed (browser flows may be unavailable)"
fi
echo "    Chromium runtime libs step complete"

echo "==> Installing Chromium for Puppeteer..."
export PUPPETEER_CACHE_DIR=/opt/render/project/src/.cache/puppeteer
mkdir -p "$PUPPETEER_CACHE_DIR"
if npx puppeteer browsers install chrome 2>&1; then
  echo "    Puppeteer chrome installed"
else
  echo "    Puppeteer chrome install failed — attempting to locate an existing binary"
fi

echo "==> Linking Chrome to bin/..."
# Preferred: the exact launchable binary in the cache dir.
CHROME_PATH=$(find "$PUPPETEER_CACHE_DIR" -type f -name "chrome" -perm -111 2>/dev/null | grep -v "chrome_crashpad_handler" | head -1 || true)
if [ -z "$CHROME_PATH" ]; then
  CHROME_PATH=$(which google-chrome chromium chromium-browser 2>/dev/null | head -1 || true)
fi
if [ -n "$CHROME_PATH" ] && [ -f "$CHROME_PATH" ]; then
  ln -sf "$CHROME_PATH" bin/chrome
  echo "    Browser executable: $CHROME_PATH -> bin/chrome"
  "$CHROME_PATH" --version >/dev/null 2>&1 && echo "    Browser runs: $("$CHROME_PATH" --version 2>/dev/null)"
else
  echo "    WARNING: Chrome binary not found — headless browser features will be unavailable."
  echo "    Enable them by running dashboard command: npx puppeteer browsers install chrome"
fi

echo "==> Build complete. Summary:"
ls -la bin/