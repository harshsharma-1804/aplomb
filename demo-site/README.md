# Agent test sites

Sample business websites with an Aplomb agent embedded, served from their own address (http://localhost:3005) so the
widget is tested the way a customer's website would use it. The pages are static; chat and voice go to the gateway.

| Page | What it is |
| --- | --- |
| http://localhost:3005/ | List of test sites |
| http://localhost:3005/nilgiri/ | **Nilgiri Health Insurance** (fictional insurer) with Isha, by chat or voice |
| http://localhost:3005/embed-example | Load any deployment: `?deployment=ad_…&gateway=…&layout=inline` |
| http://127.0.0.1:3006 | Nilgiri's policy API (this machine only): `POST /verify`, `POST /policy`, `GET /health` |

## Run it

1. Start the site and the policy API:

   ```sh
   docker compose -p aplomb-demo -f docker-compose.demo.yml up -d
   ```

2. Create the Nilgiri business, its knowledge (`knowledge/nilgiri/*.md`), the **Nilgiri Policy API** app with its two
   endpoints, the agent **Isha · Nilgiri Health Insurance** (policy tool, caller verification) and its website
   deployment, and write the deployment ID into `site/config.js`:

   ```sh
   APLOMB_USERNAME=admin python3 demo-site/seed_nilgiri.py
   ```

   It needs a license with `agent_chat` (and `browser_voice` for voice), an active AI provider (default `Litellm`,
   change with `NILGIRI_MODEL_PROVIDER`), and for voice the Deepgram and Deepgram Aura speech providers plus the
   `relay-voice` service. Running it again updates everything in place, and removes Nilgiri knowledge documents
   whose file was renamed or deleted.

On a server, `docker-compose.dokploy.yml` runs the site, the policy API and the seed for you: see
[Deploying Aplomb on Dokploy](../docs/deploy-dokploy.md).

## Trying it

Isha first confirms who she is talking to: the policy number, then the registered mobile. The gateway checks them
against `POST /verify`. After that she answers questions about that caller's own policy with the **Get my policy**
tool, which only ever returns the verified caller's record, and general questions from the knowledge.

Test policyholders (fictional, from `nilgiri-api/customers.csv`):

| Policy | Mobile | Name | Try asking |
| --- | --- | --- | --- |
| NH-204518 | 98765 43210 | Asha Rao (Gold) | "What claims have I made?", "How much cover do I have left?" |
| NH-418833 | 91234 56780 | Priya Sharma (Platinum) | "What claims have I made?", "Who is covered?" |
| NH-311207 | 99001 22334 | Tom Hale (Silver) | "When does my policy renew?" |

General questions work too: "Does the Gold plan cover maternity?", "Where is your office?", "How do I make a
cashless claim?"

## Notes

- **Saying numbers on calls:** say the policy number and mobile without long pauses. Aplomb's call intake treats a
  pause as the end of the answer, so "98765 … 43210" arrives as two answers and neither is a valid mobile. (Relay
  joins numbers said in pieces; Aplomb's intake doesn't yet.) Chat has no such limit.
- **Speech-to-text model:** the voice profile uses Deepgram `nova-3-general`. The recognition keywords are sent as
  Deepgram `keyterm`, which only Nova-3 and Flux accept; with a Nova-2 model Deepgram refuses the connection and
  calls never hear the caller. Change it with `NILGIRI_STT_MODEL`.
- **Knowledge titles matter:** Aplomb ranks knowledge by shared words, and a word in a document's title counts
  double. Title documents the way people ask ("Contact us: where to find our office, address and phone numbers"),
  or a common word like "your" in another title can win.
- Voice is English only: Deepgram's voices have no Hindi. Add a Hindi-capable text-to-speech provider (Cartesia,
  ElevenLabs or a custom one) and a `hi` voice profile to offer Hindi calls.
- Another website: add its exact origin to the deployment's **Allowed websites** (or set `DEMO_SITE_ORIGINS` before
  seeding). Microphones need HTTPS or localhost.
