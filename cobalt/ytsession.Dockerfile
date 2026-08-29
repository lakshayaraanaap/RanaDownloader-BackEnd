# Wrap the upstream webserver image so Render can discover the HTTP port.
# The upstream image has no EXPOSE instruction and binds 0.0.0.0:8080, so
# Render would default to port 80 and mark the service unhealthy/failed.
FROM ghcr.io/imputnet/yt-session-generator:webserver

EXPOSE 8080