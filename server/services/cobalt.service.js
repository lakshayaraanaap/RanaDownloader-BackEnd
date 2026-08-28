const { AppError } = require("../utils/errorFormatter");
const logger = require("../utils/logger");
const env = require("../config/env");

/**
 * Cobalt service — thin client for a self-hosted cobalt API instance
 * (https://github.com/imputnet/cobalt).
 *
 * Cobalt is a downloader/tunnel, NOT a metadata API. This service only
 * resolves a tunnel URL for a media page; it is used as a download-time
 * rescue when the native yt-dlp path fails. Analyze never consults cobalt.
 */
class CobaltService {
  constructor() {
    this.baseUrl = (env.COBALT_API_URL || "").replace(/\/+$/, "");
    this.apiKey = env.COBALT_API_KEY;
    this.timeout = env.COBALT_TIMEOUT || 30000;
    this.videoQuality = env.COBALT_VIDEO_QUALITY || "1080";
    this.platforms = new Set(
      String(env.COBALT_PLATFORMS || "")
        .split(",")
        .map((p) => p.trim().toLowerCase())
        .filter(Boolean)
    );

    if (!this.baseUrl) {
      logger.warn("Cobalt service initialized but COBALT_API_URL is not set; cobalt is disabled");
    }
  }

  /**
   * Check if Cobalt is properly configured and available.
   * @returns {boolean}
   */
  isEnabled() {
    return !!this.baseUrl && this.platforms.size > 0;
  }

  /**
   * Check if a platform should be routed to Cobalt based on configuration.
   * @param {string} platformKey - Platform key (e.g., "tiktok", "instagram")
   * @returns {boolean}
   */
  shouldUseCobalt(platformKey) {
    if (!this.isEnabled()) return false;
    return this.platforms.has(String(platformKey).toLowerCase());
  }

  /**
   * Ping the instance's info endpoint (GET /).
   * Returns true when the instance responds with valid JSON.
   * @returns {Promise<boolean>}
   */
  async ping() {
    if (!this.isEnabled()) return false;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeout);
      try {
        const res = await fetch(`${this.baseUrl}/`, {
          method: "GET",
          headers: {
            Accept: "application/json",
            "User-Agent": "RanaDownloader/1.0",
          },
          signal: controller.signal,
        });
        if (!res.ok) return false;
        const data = await res.json().catch(() => null);
        return !!(data && data.cobalt);
      } finally {
        clearTimeout(timer);
      }
    } catch (error) {
      logger.warn(`Cobalt ping failed: ${error.message}`);
      return false;
    }
  }

  /**
   * Resolve a tunnel URL for the given media page.
   * @param {string} url - Media page URL
   * @param {{ mode?: string, quality?: string }} [opts]
   * @returns {Promise<{url: string, filename: string, ext: string}>}
   */
  async getTunnel(url, { mode = "video", quality } = {}) {
    if (!this.isEnabled()) {
      throw new AppError("Cobalt service is not configured", 503);
    }

    // Derive a quality value cobalt understands. The caller may pass
    // something like "720p"/"hd"/"1080"; normalize to a height.
    let videoQuality = this.videoQuality;
    const qualityHeight = parseInt(String(quality || "").replace(/\D/g, ""), 10);
    if (qualityHeight) {
      if (qualityHeight >= 4320) videoQuality = "4320";
      else if (qualityHeight >= 2160) videoQuality = "2160";
      else if (qualityHeight >= 1440) videoQuality = "1440";
      else if (qualityHeight >= 1080) videoQuality = "1080";
      else if (qualityHeight >= 720) videoQuality = "720";
      else if (qualityHeight >= 480) videoQuality = "480";
      else if (qualityHeight >= 360) videoQuality = "360";
      else if (qualityHeight >= 240) videoQuality = "240";
      else if (qualityHeight >= 144) videoQuality = "144";
    }

    const body = {
      url,
      downloadMode: mode === "audio" ? "audio" : "auto",
      videoQuality,
      audioFormat: "mp3",
      filenameStyle: "classic",
      alwaysProxy: true,
      localProcessing: "disabled",
    };

    const headers = {
      Accept: "application/json",
      "Content-Type": "application/json",
      "User-Agent": "RanaDownloader/1.0",
    };
    if (this.apiKey) {
      headers.Authorization = `Api-Key ${this.apiKey}`;
    }

    let response;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeout);
      try {
        response = await fetch(`${this.baseUrl}/`, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
    } catch (error) {
      const reason = error.name === "AbortError" ? `timed out after ${this.timeout}ms` : error.message;
      throw new AppError(`Cobalt request failed: ${reason}`, 502);
    }

    if (!response.ok) {
      // Cobalt reports failures with status 4xx/5xx AND a JSON body that
      // carries the real error code (e.g. error.api.youtube.login). Parse it
      // before mapping so callers see the actual reason, not a bare status.
      let code = null;
      try {
        const errBody = await response.json();
        code = errBody?.error?.code || null;
      } catch {
        // body is not JSON (or empty) — fall back to the raw status
      }
      throw this._mapError(response.status, code);
    }

    let data;
    try {
      data = await response.json();
    } catch {
      throw this._mapError(response.status, null);
    }

    if (!data || data.status === "error") {
      throw this._mapError(response.status, data?.error?.code);
    }

    switch (data.status) {
      case "tunnel": {
        return this._normalizeTunnel({ url: data.url, filename: data.filename }, mode);
      }
      case "redirect": {
        // alwaysProxy: true should make cobalt tunnel instead; an external
        // redirect would route us to an untrusted third-party host.
        throw new AppError("Cobalt returned an external redirect (unexpected)", 502);
      }
      case "picker": {
        const items = Array.isArray(data.picker) ? data.picker : [];
        if (items.length === 1) {
          return this._normalizeTunnel({ url: items[0].url, filename: data.filename }, mode);
        }
        throw new AppError("This post contains multiple items; please download them individually", 400);
      }
      case "local-processing": {
        throw new AppError("Cobalt requires local processing of this media (unsupported)", 502);
      }
      default:
        throw new AppError("Unexpected response from cobalt", 502);
    }
  }

  /**
   * Health check — kept as the alias used by the health controller.
   * @returns {Promise<boolean>}
   */
  async healthCheck() {
    return this.ping();
  }

  _normalizeTunnel(tunnel, mode) {
    const filename = String(tunnel.filename || "download");
    const dot = filename.lastIndexOf(".");
    const ext = dot > 0 ? filename.slice(dot + 1).toLowerCase() : mode === "audio" ? "m4a" : "mp4";
    return {
      url: tunnel.url,
      filename,
      ext: /^[a-z0-9]{1,5}$/.test(ext) ? ext : mode === "audio" ? "m4a" : "mp4",
    };
  }

  _mapError(httpStatus, code) {
    const c = String(code || "");
    if (/content\.(unavailable|unsupported|not_found)/i.test(c)) {
      return new AppError("This media is unavailable on the source platform", 404);
    }
    if (/rate.exceeded|rate.limit/i.test(c)) {
      return new AppError("The download service is rate-limited right now. Wait a minute and try again.", 429);
    }
    if (/auth/i.test(c)) {
      return new AppError(`Cobalt authentication failed (${c})`, 502);
    }
    if (httpStatus === 429) {
      return new AppError("The download service is rate-limited right now. Wait a minute and try again.", 429);
    }
    if (c) {
      return new AppError(`Cobalt could not download this media (${c})`, 502);
    }
    return new AppError(`Cobalt request failed (HTTP ${httpStatus})`, 502);
  }
}

// Export a singleton instance
const cobaltService = new CobaltService();
module.exports = { cobaltService };