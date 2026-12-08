# Agent Platform on self-hosted Orchestrator

The Agent Registry manages text and voice agents, business and organization knowledge, and private API tools. Use the **Deploy** tab to publish a website widget or connect a custom client to the same agent.

## Licenses and usage

In **Tenant Settings → License & usage**, copy the installation ID, request a signed JSON file from the issuer, and upload it under **Signed license file**. The gateway checks the file signature and installation ID before applying it. Configure the issuer's RSA public key with `ORCH_LICENSE_PUBLIC_KEY` (SPKI PEM, literal newlines or escaped `\n`) or `ORCH_LICENSE_PUBLIC_KEY_FILE` on the gateway. The signing key stays with the issuer. Verification and usage accounting run locally. The UI shows the current UTC month's counts and allowances.

The downloaded JSON file has the shape `{"format":"aplomb-license/v1","token":"…"}`. The token is the RS256-signed license. The issuer holds the private key. Orchestrator stores and verifies the token locally using the public key.

### Sample license issuer

Run the sample issuer separately from Orchestrator, using the matching RSA private key:

```sh
LICENSE_ISSUER_PRIVATE_KEY_FILE=/secure/path/license-private.pem node tools/license-issuer/server.mjs
```

Open `http://localhost:3105`, enter an installation ID, select services and allowances, and download the signed JSON file. The script also exposes `POST /licenses`, which takes `installation_id`, `plan`, `expires_at` (ISO timestamp), `gateway_enabled`, `features`, `limits`, and optional `grace_days`. Set `ORCH_LICENSE_ISSUER_URL` on the gateway to show a link in **License & usage**. The sample listens on loopback by default. A non-loopback bind requires a separate access token of at least 32 characters. Keep the signing key with the issuer.

The signed token contains these claims:

| Claim | Value |
| --- | --- |
| `iss` | `aplomb-licensing` |
| `aud` | `aplomb-self-hosted` |
| `sub` | Installation ID shown in the dashboard |
| `jti` | Unique license ID |
| `plan` | Display name for this license |
| `exp` | Expiry in Unix seconds |
| `grace_until` | Optional end of publishing grace in Unix seconds |
| `gateway_enabled` | Optional boolean allowing direct registered API requests. Defaults to true for earlier licenses. |
| `features` | Array containing the purchased capabilities from `agent_chat`, `browser_voice`, and `telephony` |
| `limits` | Object of optional monthly allowances. A missing meter means unlimited. A value of zero disables consumption on that meter. |

The base API Gateway remains available without an imported license. Agents created before the licensing migration retain legacy chat and MCP access when `AI_ENABLED=true`. New agents require an Agents or Voice license. New widget and deployment API channels require their corresponding entitlement.

After expiry and any grace period, publishing is blocked and existing active deployments can continue using the capabilities on the installed license. Quotas still apply. Importing a replacement license applies its capabilities and limits to current usage immediately.

- `gateway_requests` counts admitted requests to registered endpoints. Sign-in, dashboard, and health calls are excluded.
- `agent_turns` counts admitted chat requests through the widget, deployment API, and existing chat API. Tool calls inside a turn are part of that turn.
- `browser_voice_minutes` counts each started minute of connected voice, rounded up per session in the current UTC month. Calls stop when the allowance is exhausted or the authorized session ends.
- `telephony_minutes` is reserved for a future phone channel.

## Create a chat agent

1. Turn on `AI_ENABLED` and import a license with `agent_chat` enabled.
2. In **Businesses**, create the owning business and add plain-text knowledge. Mark website-facing documents **Public**. Use the **Organization knowledge** collection for documents agents can share.
3. In **Agent Registry → Bindings**, assign the business, model provider, and any organization knowledge. Bind the AI-enabled applications and grant the required read or write access. Select the individual endpoints the deployment may call from those bindings. Their descriptions and request schemas determine what the model sees.
4. In **Deploy**, choose a public or sign-in-required deployment. Add a website's exact origin to embed the widget, or leave origins empty to use a server-side client.
5. Use a public tool for availability or creating a new reservation. Use a **Verified record** tool to access or change an existing reservation. For member account tools, use **Signed-in account**. For an account tool in a different registered app, configure its identity argument to use the same signed-in subject identifier.

For record verification, configure a private POST endpoint accepting `reference` and `code`. Its gateway response schema must contain `verified` as a boolean and `resource_id` as a string on success. An optional second POST endpoint accepts `reference` and sends the code. Orchestrator injects the verified resource ID into the tool argument you choose. The verification fields stay out of the model conversation.

Multiple agents can use the same published, AI-enabled app. Set read and write access separately for each agent in **Bindings**. Removing an app from one agent leaves the other agents' bindings in place.

When calling `POST /__ai/chat` with an app session cookie, send `bot_id` in the JSON body if that session can use multiple chat agents. The app's `GET <base_path>/__me` response lists the session's `bot_ids`. Users sign in again to pick up newly assigned agents. Removing a binding takes effect for existing sessions immediately.

## Embed or call the API

Copy the generated widget script from **Deploy**, for example:

```html
<div id="website-agent"></div>
<script async src="https://gateway.example.com/__ai/agents/widget.js"
        data-deployment="ad_example" data-container="website-agent"></script>
```

Omit `data-container` for the floating launcher. In **Deploy → Customize widget → Appearance**, set the widget title, subtitle, launcher text, theme, color, position, and fallback greeting.

The widget header has an **expand** button (turn it off under **Expand button**). It shows arrows pointing out, and in once expanded, drawn in the widget's text color. To use other icons, restyle or replace them with CSS: the icon is an `svg.expand-icon` inside the button, and `[data-expanded]` marks the expanded state, e.g. `.expand-icon { display: none; } [data-widget="expand"]::before { content: "⤢"; } [data-expanded] [data-widget="expand"]::before { content: "⤡"; }`. Expanded, the widget opens as a centered window over the dimmed page, from the floating and the inline widget alike. Chat fills the window. On a call the transcript of both sides fills the left half, one bubble per turn, and the right half holds only the voice button, its state and the call controls (mute, end call, push-to-talk when enabled). With push-to-talk on, the caller holds **Hold to talk** or the Space bar (anywhere on the page except in a text field) to speak; the button says so under its label, shows *Listening…* while held, and mute is put away because the microphone is only open while held. Designs can style the button's two lines as `.talk-label` and `.talk-key`, and the held state as `[aria-pressed="true"]`. Escape, the button again, or a click outside the window brings it back. On small screens it fills the screen. While expanded, the widget element and a design's root carry `data-expanded`.

In chat, visitors can send another message while a reply is on its way, to correct or add to the question: the pending reply is dropped (the server stops that turn) and the agent answers the messages together.

The widget is plain HTML in your page (no iframe or shadow root), inside `<div class="orchestrator-agent-widget">`, so your site's CSS can restyle it. Its own styles are scoped to that element with zero specificity for the scope, so a selector that names it wins, for example `.orchestrator-agent-widget .launcher { border-radius: 4px; }`. The widget color is the `--accent` custom property: `.orchestrator-agent-widget { --accent: #0a7f6f; }` on your site, or `--accent` in a custom design, overrides the color set in the console. While a call runs, the element also carries `data-call` (see below).

On deployments with both channels, the default widget opens in **Chat**. **Talk** opens the voice area, and selecting the microphone starts the call. Voice-only deployments open directly in the voice area.

### Ask intake questions before answering

In **Agent Registry → Intake**, enable intake and add the questions in order. The greeting and disclosures still come from **Behaviour**. The introduction, questions, and handoff message can be set in each agent language. The agent runs intake on both deployment chat and browser voice before accepting a question for the model.

Give each question a field name and an answer type. To check answers against an existing system, enable **Require record verification** and choose a **Verification source** from App Registry. The source is a published POST endpoint with typed request body fields and a boolean result in its response schema. Map its required inputs to the relevant questions, then choose the boolean result and an optional verified record ID. Field names follow the endpoint schema, so the same flow can verify a membership, booking, account, or any other record the source supports.

The verifier receives the mapped answers. Orchestrator discards them after the check and uses the returned record ID only to scope verified-record tools.

The widget handles intake automatically. Custom chat clients can start with `POST /__ai/agents/<deployment>/intake` and an empty JSON object, then POST each `answer` with the returned `session_id`. Send that ID as `intake_session` to the chat endpoint after intake returns `status: "complete"`. Keep intake answers out of the `messages` array. Starting a new conversation restarts intake.

A custom interface can send:

```http
POST /__ai/agents/ad_example/chat
Content-Type: application/json

{"messages":[{"from":"user","to":"bot","message":"Do you have tables at 7?"}]}
```

The result includes the messages with the agent reply appended. Send recent history on the next turn. For authenticated browser clients, use the app's session cookie when available. For cross-site clients, open the deployment's `/authorize?origin=<allowed-origin>&state=<32-hex-characters>` endpoint in a popup after sign-in. Check the popup's origin, window reference, and state before accepting the posted session token and sending it as `Authorization: Bearer …`. Record verification returns a short-lived token to send in `X-Agent-Verification`. Public widget IDs can appear in HTML. Store private application credentials and provider keys server-side.

### Customize the embedded widget

In **Agent Registry → Deploy**, open **Customize widget** on the deployment. Under **Appearance**, set **Layout** to
**Custom design**, pick a design from **Start from a template…** (the built-in ones and your own from
**Manage → Creatives**) and edit its HTML and CSS, use the desktop or mobile preview to try a sample conversation (expand it from its header, or start a sample call from the voice button to see voice mode), then
select **Save widget**. The same embed code loads the design on the next page load. Setting **Layout** back to
**Default widget** uses the built-in layout and keeps the custom design for switching back. **Save as template**
keeps the design in Creatives to start other deployments from. A deployment keeps its own copy of the design, so
later changes to the template don't change it. **Test page** opens a sample website in a new tab with the widget on
it, as visitors will see it; it follows your edits while it stays open, and its replies and calls are samples. When
a design sets its own color in its CSS (`:root { --accent: … }`), **Widget color** changes that value in the design.

A custom design keeps one size whether it shows the chat or a call: the conversation, or the call captions, take the
space and scroll. The panel is 640px tall (less on short screens); set `--widget-panel-height` in the design, for
example `:root { --widget-panel-height: 560px; }`, to change it.

Keep the `launcher`, `panel`, `messages`, and `composer` slots and arrange them with HTML. The
`messages` and `composer` slots belong inside the panel. Optional slots such as `input`, `send`,
and `voice` let you place controls within the composer. The runtime supplies controls for slots omitted
from the layout. Add `data-widget-label` to rename buttons or change the input prompt. The deployment's **Launcher
text**, when set, replaces the launcher's label.
An optional `expand` button goes inside the panel and an optional `mute` button inside the composer; without them
the runtime adds its own next to `close` and next to `voice`. Expanded, the runtime centers the panel. On a call it
puts the captions in the left half (the full transcript is in `.voice-transcript`), hides the header except its
expand and close buttons, and centers the rest in the right half. Override any of it with `[data-expanded]` rules,
for example `[data-expanded] [data-widget="panel"] { border-radius: 20px; }`.
For voice, add the optional `captions` slot inside the panel to show the live transcript (`.caller-caption` and
`.agent-caption`). While a call runs, the design's root element (`.widget-root`) carries
`data-call="connecting"`, `"listening"`, `"thinking"` or `"speaking"`, so CSS can switch to a voice screen, for
example `[data-call] [data-widget="messages"] { display: none; }`. The voice button has
`aria-pressed="true"` during the call. A deployment with voice and no chat opens on that voice screen: before the
call starts and after it ends the root carries `data-call="ready"` (style it with `[data-call="ready"]`, for
example to show the voice button as a start button). Without voice, the voice button is hidden.
Use layout elements, text, CSS, and embedded raster images, such as a PNG data URL. The design is drawn as HTML in
the page, and its CSS applies only inside the widget: every selector is scoped to it, `html`, `body` and `:root`
mean the widget itself (so `:root { --accent: #0a7f6f; }` sets the design's color), and `@keyframes` names are made
unique. Images and fonts must be `data:` URLs; `@import` and files from other sites are refused, and scripts are
never run. Orchestrator handles the conversation and access controls.

### Creatives: widget designs and email templates

**Manage → Creatives** keeps reusable HTML and CSS templates, for administrators and sub-administrators. There are
two kinds:

- **Widget designs**, in the Customize widget format above. Pick one in Customize widget to start a deployment's
  design from it.
- **Emails**, with a subject, HTML, CSS and an optional plain-text version (made from the HTML when empty). The CSS
  is added to the email's `<head>`. Scripts, forms, frames and `javascript:` links are refused.

Built-in templates (Starter, Pulse and Concierge designs; Sign-in code, Verify email, Welcome and Notice emails) are
read-only; **Duplicate** one to make your own. Each template has a **code name** (the built-in Welcome email is `welcome`).

Templates use placeholders: `{{ name }}` puts in a value, HTML-escaped; `{{{ name }}}` puts in trusted HTML as it is;
`{{ user.first_name }}` reads a nested value. A missing value is left empty. The editor previews an email with sample
values for each placeholder.

Endpoint scripts render a template by its code name with `ctx.templates.render`:

```js
const email = ctx.templates.render("welcome", { app_name: "Aplomb", name: "Asha", action_url: "https://example.com", action_text: "Get started" });
// email.subject, email.html (a complete HTML document) and email.text: send them with any email service.
```

For a widget design it returns `{ html, css }` with the placeholders filled in. An unknown code name throws an
error with code `TEMPLATE_NOT_FOUND`. Emails in Creatives are a library: Aplomb's own sign-in and verification
emails don't use them yet.

## Enable live browser voice

The voice deployment uses the separately running **Relay** Python runtime. Orchestrator keeps the agent configuration, knowledge, user identity, and permissions. Relay handles WebRTC and speech. The Relay adapter is shipped in this repo and uses the installed Relay runtime's existing transport, turn detection, and speech builders.

Build the Relay base image from a compatible Relay checkout (tested with Relay commit `40292b1`, Pipecat 1.17.0):

```sh
docker build -t relay-runtime:local \
  -f /path/to/relay-voice-agent-platform/application/services/runtime/Dockerfile \
  /path/to/relay-voice-agent-platform/application
```

Set `ORCH_RELAY_TOKEN` to a private random value of at least 32 characters, then start the optional service:

```sh
docker compose -f docker-compose.sqlite.yml -f docker-compose.relay.yml \
  up -d --build orchestrator-unified relay-voice
```

The Relay image can also be supplied via `RELAY_RUNTIME_IMAGE`. Configure browser and Relay ICE servers using `ORCH_RELAY_BROWSER_ICE_SERVERS` and `RELAY_ICE_SERVERS`. Use a reachable TURN server when Docker, NAT, or firewalls prevent a direct media path. Widgets need HTTPS or localhost for microphone access.

Import a `browser_voice` entitlement. Add STT and TTS drivers and their vault credentials under **Tenant Settings → AI Providers** in the **Speech to Text Providers** and **Text to Speech Providers** pages, assign them in **Agent Registry → Voice**, and enable voice on its deployment. Custom speech providers need their base URLs in the gateway host allowlist.

In **Agent Registry → Overview**, add the languages the agent speaks and set the default. In
**Voice → Speech**, select a language to assign its STT provider, recognition locale, TTS provider, and voice.
Model settings can inherit the tenant provider's model. Preview voices in the editor using the draft speaking
rate and pronunciation rules. **Browse voices** opens the provider's whole voice list: search it, filter by gender,
language, accent and tag (whatever the provider reports; Cartesia gives gender and accents, ElevenLabs and Deepgram
also give tags), and press play on any voice to hear it say the sample phrase, without choosing it first. A voice ID can
still be typed in. A language needs active providers and a configured voice to be spoken on calls.

**Settings for: Phone calls** (on Speech and Listening) gives phone calls their own version. Each language uses the
browser settings until you untick *Use the browser settings for phone calls*: it then has its own providers, models and
voice (for example a phone-tuned recognition model). Listening works the same way, without push-to-talk. Pronunciations
and the call flow are shared. While editing the phone version, samples play as a caller hears them: 8 kHz mu-law,
300 to 3,400 Hz (*Hear as a phone call*). Stored as `voice.phone` (`profiles`, optional `listening`); the orchestrator's
`voiceRoutes(settings, "phone")` resolves it for a phone call. Phone numbers are not connected to Aplomb's gateway yet.

There is no language picker in the widget: with more than one language, the agent asks first, before saying
anything else. The opening is only "Which language would you like to continue in: English or বাংলা?" (in chat,
asked once in each offered language that has built-in wording: English, Hindi, Bengali, French, Spanish, German and
Portuguese; on a call, in the language the call starts in). The answer is recognised without the model: a language
named in any of the offered languages ("Bengali", "বাংলা", "bangla please") or by position ("the second one"). The
agent confirms, then says the AI and recording disclosures, the greeting and the first intake question in that
language. A first message that is a question instead gets the opening in the language it is written in (or the
default), then its answer. On a call, the voice and speech recognition switch to the chosen language's providers.
Calls start in the default voice language, and a language chosen in the chat carries over to a call when it has a
voice.

Texts with no version in the chosen language (Behaviour's disclosures, greeting and goodbye, the intake
introduction, questions and messages, and the built-in lines such as "Thank you. You're verified.") are translated
from the default language by the agent's own model when a visitor first picks that language. The translations are
kept in memory and reused until the text changes or the server restarts; a translation you enter yourself always
wins. If the model can't be reached, the default-language text is used.

**Voice → Listening** controls microphone sensitivity, how many words interrupt the agent, and push to talk.
**Wait after the caller pauses** (default 1.2 seconds) is how long the caller can stop between sentences and
still be in the same turn: the agent answers once they have been silent that long and sound finished, so
several sentences reach it as one message. A longer wait suits callers who pause to think; every answer
starts that much later. If the caller goes on talking after the turn has ended, their new turn replaces the
answer still being prepared and includes everything they said.
**Voice → Call flow** controls the timing and wording of holding messages and when to check in or hang up
after silence. Built-in call prompts use English for languages without a translation. You can provide holding
messages for each configured language.

Holding messages play only while the agent is looking something up; an answer given without a lookup (or a caller
asking for a moment) gets no first message. **Holding messages** chooses their wording:

- **Written by the agent to fit the question** (the default): first a quick filler ("Hang on a moment.", "I'm on
  it."), varied and never twice running, in English, Hindi, Bengali, French, Spanish, German and Portuguese. Then
  lines the agent's model writes for the question, in the call's language, from the last few messages: a
  still-working line ("Still on it, finding your renewal date now.") and a long-wait apology. They never repeat a
  line already said on the call, and they're written only for slow answers. The messages you set play whenever the
  agent's lines aren't ready in time, and for the first line in other languages.
- **Always use my messages**: the messages you set, word for word.

A long wait alternates the long-wait and still-working messages. On a call, a model step that takes more than 18
seconds is stopped and asked again once.

In **Behaviour**, identity, speaking style, response instructions, and guardrail rules guide the chat and voice
model. Add optional greetings and AI disclosures for each language. A recording disclosure plays at the beginning
of the voice call. Openings fall back to the agent's default language when a translation is missing, and the
deployment's fallback greeting is used when there is no applicable greeting in Behaviour.

### End the conversation when the user says goodbye

In **Agent Registry → Behaviour → Ending the conversation**, choose whether a goodbye ends chat conversations,
hangs up voice calls, or both. **Recognise common goodbyes** covers "bye", "that's all", "I'm done", "end the call",
"hang up" (English and Hindi), and "no thanks" right after the agent asks whether there's anything else. Add your own
phrases, one per line in any language: a message that contains a phrase as whole words ends the conversation, so
prefer specific phrases over single words. The agent replies with the closing message for the conversation's
language, or a built-in one, without calling the model. A goodbye during intake also ends the conversation.

On calls the agent hangs up about a second after the closing message finishes, and the widget shows "Call ended."
In chat, the widget closes the conversation until the user starts a new one. Custom clients see `"ended": true` in
the chat or intake response. Agents saved before this setting end on common goodbyes in both channels.

Custom interfaces get the opening (`opening`, ending with the language question when `ask_language` is true)
from a deployment's `/config` endpoint. Send the first message without a `language`: the chat and intake responses
return the `language` the visitor chose, which later requests pass back as `language`. A WebRTC offer to
`POST /__ai/agents/<deployment>/voice` may pass a `language` from `voice_languages`; without one, the agent asks on the
call. Apply the returned SDP answer to the audio peer. Collect ICE
candidates into the SDP before posting the offer. To end the call, close the peer and call
`DELETE /__ai/agents/<deployment>/voice/<session_id>`.

## Activity

Admins can filter **Activity** by API requests, agent turns, or tool calls. Registered API requests show method, route template, source, HTTP status, and elapsed time. Agent turns show the question and final response in their details, with related tool calls grouped underneath. Direct request bodies, HTTP credentials, and tool arguments are excluded from the Activity feed. New Activity records use `LOG_RETENTION_SECONDS` (30 days by default).

Activity also shows request volume and median/p95 latency over time. Filter by time range, event type, or agent channel, and sort by duration to find slow events. Details include a timing waterfall for routing, authentication, validation, upstream calls, scripts, and response transformations. Agent traces include knowledge retrieval and scoring, model rounds, and tool execution. Relay adds speech-to-text, end-of-turn detection, time to first audio, and audio output. Voice response latency is measured from the end of caller speech to audio reaching the output transport. The Relay round trip includes the gateway stages, so overlapping bars are expected. Stage timing starts with the timing migration.

### Activity and logging

In **Workspace → Activity → Agent turns**, select an agent or sort the events by agent and duration.
The agent table reports whole-turn latency. The model table uses each model call as one sample,
including intent classification and additional rounds after tool execution. Each turn's details show
the provider, requested model, reported model when supplied by the provider, call purpose, and duration.
If an upstream gateway omits the backend model, Activity displays the requested model.

**Workspace → Logging** is admin-only. In **Capture settings**, enable logging and add named rule
sets. Each rule can match a target prefix, direction, and category. Rules run from top to bottom,
and the first enabled match applies. **Use next matching rule** lets a category fall through.
**Skip this traffic** stops capture for a match. Events without a match are skipped. Existing
single-policy settings appear as **Default capture**.

Logs and rules are persisted in the tenant's SQLite database. Each new log records the applied
rule set, and the list can be filtered by rule. Select **Related logs** to follow the same request
across inbound, outbound, and internal entries.

Capture defaults to off. Body capture can contain personal data. The gateway masks common credential
fields, omits query strings and credential headers, and limits authentication and dashboard traffic
to metadata. Streamed and binary payloads, raw WebRTC media, and bodies over the configured byte limit
are not stored. The configured retention window and the 100,000-entry cap apply to the log store.

### Business knowledge and document previews

In **Agent Registry → Bindings**, set the owning business and add other knowledge collections as
needed. **Include public knowledge from all businesses** includes current and future business
collections. To let authenticated users retrieve signed-in documents from another business,
enable that access explicitly for its collection. Organization knowledge remains a separate
option. Public requests and record-verification grants only see public documents.

In **Businesses**, add text or upload Markdown, PDF, Word, or text files up to 5 MB. PDFs must
contain selectable text. **View** shows the extracted text and the exact chunks the agent
searches. Saving an edit or replacing a file updates the indexed chunks.

### Provider connection tests

In **Tenant Settings → AI Providers**, open an AI or speech provider and select **Test connection**.
The test uses the current form values, including unsaved changes, and reports success or
failure and latency. Cartesia and ElevenLabs require a test voice ID for synthesis. Existing
vault references can be changed in the editor, or their values rotated in **Secrets**.
Deactivating a provider preserves agent assignments while excluding the provider from new calls.

In the provider editor, the **Model** dropdown loads automatically after you choose the driver,
base URL when required, and vault key. The gateway requests the catalog server-side. You can
enter a model ID manually when a catalog is unavailable or doesn't include your deployment.
Deepgram uses the projects visible to the key where allowed and labels the public catalog fallback.

When adding a provider, choose a **Service** to fill in its endpoint and available defaults.
New providers start active. Use the provider list to activate or deactivate an entry.

## Keep secrets in your own vault

**Settings → Secrets** has two tabs. **Aplomb secrets** are encrypted and stored in Aplomb.
**Vault secrets** read their value from a vault you already run: that tab shows one card per
vault connection, with the secrets that read from it. Select **Add vault connection** to connect:

- **HashiCorp Vault**: the address, KV version 1 or 2, the mount, and either a token or an
  AppRole role ID with its secret ID. Vault Enterprise namespaces are supported.
- **AWS Secrets Manager**: the region and an access key ID. The secret access key is signed
  into each request; Aplomb doesn't need the AWS SDK.
- **Other vault (HTTP API)**: a URL containing `{path}` (and optionally `{key}`), the header
  that carries the credential and its prefix, and where the value sits in the JSON answer.
  A plain-text answer is used as it is.

The credential that opens a vault (token, secret ID, or secret access key) is an Aplomb
secret, so it stays encrypted; it can't come from another vault. The vault's host must be on
the **Host Allowlist**. **Test by reading one secret** checks the settings before you save
them, and only reports the length of what it read.

Then select **Add secret** on the connection's card and give the path and, when the entry
holds several values, the key. Aplomb reads the value once to check it, then keeps it in
memory only, never on disk. It reads it again every few minutes; if the vault is unreachable,
the last value keeps working for up to an hour. The **Value** column shows whether each vault
secret is loaded, and **Check** reads it again now. Rotate the value in the vault itself; use
**Change path** to point the secret somewhere else. A vault connection can't be deleted while
secrets read from it, and neither can the secret that opens it.

Wherever the console asks you to choose a secret (provider API keys, mail passwords, client
secrets, database passwords, variables), the list can be searched by name, description, vault
or path, and is grouped into secrets stored in Aplomb and secrets from each vault connection.
