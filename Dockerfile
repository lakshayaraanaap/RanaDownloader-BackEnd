# RanaDownloader backend — Render Docker runtime.
# The app shells out to yt-dlp, ffmpeg, and Puppeteer's bundled Chromium,
# so all three system dependencies are baked into this image.
FROM node:20-slim

# Cache dir must match between the browser install below and runtime lookups.
ENV NODE_ENV=production \
    PUPPETEER_CACHE_DIR=/opt/puppeteer-cache

# ffmpeg: media muxing/transcoding (HLS remux, audio extraction).
# Shared libs: required by Puppeteer's bundled headless Chrome on Debian.
RUN apt-get update && apt-get install -y --no-install-recommends \
        ffmpeg \
        ca-certificates curl \
        libnss3 libnspr4 libatk1.0-0 libatk-bridge2.0-0 libcups2 \
        libdrm2 libxkbcommon0 libatspi2.0-0 libxcomposite1 libxdamage1 \
        libxfixes3 libxrandr2 libgbm1 libpango-1.0-0 libcairo2 libasound2 \
        fonts-liberation \
    && rm -rf /var/lib/apt/lists/*

# yt-dlp standalone binary (self-contained, no Python needed).
ARG YTDLP_VERSION=2026.08.19
RUN curl -fsSL "https://github.com/yt-dlp/yt-dlp/releases/download/${YTDLP_VERSION}/yt-dlp_linux" \
        -o /usr/local/bin/yt-dlp \
    && chmod +x /usr/local/bin/yt-dlp

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

# Explicitly install the Chrome build Puppeteer expects at runtime. Relying on
# the npm postinstall hook silently skips in some CI/docker environments.
RUN npx puppeteer browsers install chrome

COPY server ./server

EXPOSE 10000
CMD ["npm", "start"]
