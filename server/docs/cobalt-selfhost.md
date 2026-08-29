# Self-hosting a cobalt instance for RanaDownloader

Cobalt (https://github.com/imputnet/cobalt) is the media downloader backend
used as a **download-time rescue** layer: when the native yt-dlp path fails,
RanaDownloader asks your own cobalt instance for a tunnel URL and streams it.

Hosted instances (`api.cobalt.tools`) are bot-protected and are **not** intended
for use by other projects. You must run your own instance.

## Requirements

- Node.js >= 18
- git
- pnpm

## 1. Get the code

```sh
git clone https://github.com/imputnet/cobalt.git
cd cobalt/api
pnpm install
```

## 2. Configure `API_URL`

Create a `.env` file in `cobalt/api` (only `API_URL` is required):

```
API_URL=http://localhost:9000/
```

If the instance is not on the same machine as RanaDownloader, point `API_URL`
at its public address and make sure it is reachable over HTTPS.

## 3. Create an API key

Generate a UUID:

```sh
node -e "console.log(crypto.randomUUID())"
```

Create a `keys.json` file in the instance directory so RanaDownloader can
authenticate with a static key (no JWT/turnstile needed):

```json
{
  "<your-uuid-here>": {
    "limit": "unlimited"
  }
}
```

Make the keys file available to the container/process and require auth:

```
API_KEY_URL=file:///keys.json
API_AUTH_REQUIRED=1
```

> See upstream docs: `docs/protect-an-instance.md` (how to protect your
> instance) and `docs/run-an-instance.md` (how to run it).

## 4. Optional: cookies for private videos

Create a `cookies.json` in the same directory as `docker-compose.yml` for
services that require authentication to view public content (example:
`examples/cookies.example.json`).

## 5. Run it

```sh
pnpm start
```

Verify it responds:

```sh
curl -H "Accept: application/json" http://localhost:9000/
```

## 6. Point RanaDownloader at it

Set these in your backend environment:

```
COBALT_API_URL=http://localhost:9000/
COBALT_API_KEY=<your-uuid-here>
```

`COBALT_PLATFORMS` defaults to every cobalt-supported platform. Leave
`COBALT_API_URL` empty to disable cobalt entirely (backend behaves as before).

## 7. Deploying both on Render (blueprint)

`render.yaml` already defines **two** services in this repo:

- `ranadownloader-backend` (Node web service)
- `ranadownloader-cobalt` (Docker web service — `cobalt/Dockerfile` bakes
  `cobalt/keys.json` into the `ghcr.io/imputnet/cobalt` image)

The committed `cobalt/keys.json` contains a **placeholder** UUID only. Generate
a real key before deploying (do not reuse the placeholder — anyone reading this
repo would be able to authenticate to your instance):

```sh
node -e "console.log(crypto.randomUUID())"
```

Then set the SAME value in:
1. `cobalt/keys.json` (the cobalt service's key store), and
2. the backend service's `COBALT_API_KEY` Render environment variable
   (marked `sync: false` — set it in the Dashboard, never in `render.yaml`).

On Render:

1. **Push this repo** to GitHub and create a Blueprint from `render.yaml`
   (New → Blueprint → "Blueprint instance"). Both services deploy together.
2. Set the backend service's `MONGODB_URI`, `CORS_ORIGIN`, `APP_URL`,
   `COBALT_API_KEY` and any other `sync: false` values in the Dashboard.
3. After the first deploy, check the **cobalt** service URL in the Dashboard
   (e.g. `https://ranadownloader-cobalt-<hash>.onrender.com/`). If it differs
   from `https://ranadownloader-cobalt.onrender.com/`, update **both**:
   - `API_URL` in the cobalt service, and
   - `COBALT_API_URL` in the backend service.
4. Verify: `curl -H "Accept: application/json" https://<cobalt-url>/` returns
   `{ "cobalt": ... }` and the backend `/ready` reports `cobalt: "ok"`.

### Render caveats

- Free instances **sleep after inactivity**; the first rescue request spins the
  instance back up (cold start). Use a paid plan (e.g. Starter/Hobby) for both
  services if you need consistent downloads.
- **Never commit a real API key.** `cobalt/keys.json` and `render.yaml` must
  only ever contain the placeholder or a generated value you rotate afterwards.
  If a key ever leaks, generate a new UUID and update it in `cobalt/keys.json`
  and the backend's `COBALT_API_KEY`.