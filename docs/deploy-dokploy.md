# Deploying Aplomb on Dokploy (with the Nilgiri demo)

`docker-compose.dokploy.yml` runs Aplomb on a server managed by Dokploy, set up with the Nilgiri Health Insurance
demo: the agent Isha on a test website, by chat and voice. Dokploy builds everything from this repository, so the
server needs no SSH access and no other repository.

| Service | What it is | Reached at |
| --- | --- | --- |
| `aplomb` | Console, admin API and agent gateway (one container, SQLite in the `aplomb-data` volume) | `APLOMB_PUBLIC_URL` (Dokploy domain, port 3002) |
| `relay-voice` | Voice calls: speech to text, the agent's turn through the gateway, text to speech. Host networking for call audio | WebRTC UDP 32768–60999; the gateway talks to it on Docker's bridge address |
| `demo-site` | The Nilgiri test website with the widget | `DEMO_SITE_URL` (Dokploy domain, port 80) |
| `nilgiri-api` | Nilgiri's fictional policy API (caller verification and policy lookup) | Inside Docker only |
| `nilgiri-seed` | One-shot job on every deploy: sets up the demo in Aplomb and writes the site's `config.js` | Exits when done |

`relay-voice` is built from the Relay runtime source in `relay-runtime/` (see `relay-runtime/RELAY_VERSION`).

## Before you start

- Two DNS names pointing at the server, e.g. `aplomb.example.com` and `nilgiri.example.com`.
- The server's firewall open for **UDP 32768–60999** (call audio), as for Relay. Without it chat works but calls
  connect and stay silent.
- A **license** with `agent_chat` (and `browser_voice` for calls). Licenses are tied to the installation ID Aplomb
  creates on its first start, so you import it after the first deploy. You need the license **public key** now.
- A model provider (any OpenAI-compatible endpoint: LiteLLM, OpenAI, a self-hosted model) and, for calls, a
  Deepgram API key. You add both in the console after the first deploy: providers and keys are never set in
  the environment.

## Deploy

1. In Dokploy, open a project and create a **Compose** service.
   - Provider: **GitHub**, repository `AcceleratingDigital/aplomb`, the branch to deploy.
   - Compose Type: Docker Compose. Compose Path: `./docker-compose.dokploy.yml`.
   - Leave **Isolated Deployments** off: the compose file joins `dokploy-network` itself.
2. **Environment** tab: paste `deploy/dokploy.env.example` and fill it in. Generate the secrets with
   `openssl rand -hex 16` (exactly 32 characters, for `SECRETS_ENCRYPTION_KEY`) and `openssl rand -hex 32`.
   `ORCH_LICENSE_PUBLIC_KEY` is the PEM on one line with `\n` between lines:
   `awk 'NF {printf "%s\\n", $0}' license-public.pem`.
   `SECRETS_ENCRYPTION_KEY` encrypts the vault: never change it after the first deploy.
3. **Domains** tab, HTTPS on (Let's Encrypt) for both:
   - your Aplomb name → service `aplomb`, port `3002` (the same address as `APLOMB_PUBLIC_URL`);
   - your demo name → service `demo-site`, port `80` (the same address as `DEMO_SITE_URL`).
4. **Deploy**. The first build takes several minutes (the console, and the voice runtime's Python packages).

## First deploy: set up the console, then seed again

On the first deploy the seed stops at the license check (its log says so, under the `nilgiri-seed` container in
Dokploy's Logs). Then, in the console:

1. Open `APLOMB_PUBLIC_URL` and sign in with `APLOMB_ADMIN_USERNAME` / `APLOMB_ADMIN_PASSWORD` (it asks you to
   change the password; the seed keeps using the one in the Environment tab, so update it there too).
2. **Tenant Settings → License & usage**: copy the installation ID, issue a license for it, and import it.
3. **Secrets**: add the model provider's API key and the Deepgram API key.
4. **Tenant Settings → AI Providers**: add the model provider with its key. The seed uses the active provider named
   `Litellm`, or else the first active one.
5. For calls, the speech providers: **Deepgram** (speech to text) and **Deepgram Aura** (text to speech), both with
   the Deepgram key.
6. **Deploy** again. The seed runs on every deploy and now finishes: its log ends with
   `Agent Isha · Nilgiri Health Insurance (…) with model …; voice on.`

Open `DEMO_SITE_URL` and choose **Nilgiri Health Insurance**. Isha first checks the policy number and registered
mobile; test policyholders are listed in `demo-site/README.md` (e.g. NH-204518 with 98765 43210).

## What the seed does

`demo-site/seed_nilgiri.py`, through the admin API with the admin account:

- uses the providers you added in the console; it never creates providers or secrets. With no model provider yet
  it still sets everything up (Isha just can't answer until one is chosen); the model you pick for Isha in the
  console is kept on later deploys;
- creates or updates the Nilgiri business and knowledge, the **Nilgiri Policy API** app (pointing at `nilgiri-api`),
  the agent Isha (intake, policy tool, goodbye ending) and her website deployment, allowed on `DEMO_SITE_URL`;
- writes `config.js` (the gateway address and deployment ID) into the `demo-config` volume that `demo-site` serves.

It updates the agent's persona, rules and settings every time, so edit Isha in the console only for experiments,
or change the seed. Voice is turned on only when the Deepgram providers exist, the license has `browser_voice`
and `relay-voice` is ready (the seed waits up to two minutes for it).

## Updating

- **New code:** push to the deployed branch and Deploy (or turn on Dokploy's auto deploy). Migrations run on start;
  the database stays in the `aplomb-data` volume.
- **New Relay runtime:** `tools/sync-relay-runtime.sh /path/to/relay-voice-agent-platform <commit>`, then compare
  `relay-runtime/services/runtime/Dockerfile` with `relay-voice/Dockerfile.bundled` and commit.
- **Backups:** the whole state is the SQLite file in `aplomb-data` (`/app/data/orchestrator.db`). Back up that
  volume (Dokploy's volume backups, or copy the file while the service is stopped), together with
  `SECRETS_ENCRYPTION_KEY`: without it the vault can't be read.

## If something doesn't work

| Symptom | Check |
| --- | --- |
| Signing in to the console does nothing | Open it over HTTPS: production session cookies are Secure. |
| `nilgiri-seed` log: license doesn't allow publishing chat agents | Import the license (above) and Deploy again. |
| `model: none yet` in the seed log | Isha exists but can't answer: add an active provider in Tenant Settings → AI Providers and choose it for Isha, or Deploy again and the seed attaches it. |
| Demo page says the agent isn't available / blocked origin | `DEMO_SITE_URL` must be exactly the page's origin (scheme, host, no trailing slash). Deploy again after changing it. |
| `voice: skipped` in the seed log | Active Deepgram and Deepgram Aura speech providers, `browser_voice` in the license, and `relay-voice` running (its log in Dokploy). |
| Calls connect but there is no sound | UDP 32768–60999 open in the server's firewall; for callers behind strict networks add a TURN server to both ICE settings. |
| `relay-voice` keeps restarting: cannot assign requested address | `RELAY_VOICE_BIND` must be the server's `docker0` address (`ip -4 addr show docker0`). |
| Isha can't verify callers | In the console, **Upstream allowlist** must contain `nilgiri-api` (set on first start from `UPSTREAM_HOST_ALLOWLIST`). |

Relay's own Dokploy deploy can run on the same server: `relay-voice` uses port 8766 (Relay's runtime uses 8765) and
the gateway's local port is 3012.
