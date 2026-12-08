import { sqliteTable, text, integer, uniqueIndex, index, primaryKey } from "drizzle-orm/sqlite-core";

// ── organizations ─────────────────────────────────────────────────────────────
// Single row — the tenant identity for this instance (SaaS VM or self-hosted).
// No org_id discriminator needed anywhere else — the DB IS the org.
export const organization = sqliteTable("organization", {
  id:         text("id").primaryKey(),
  name:       text("name").notNull(),
  slug:       text("slug").notNull().unique(),
  // Org-level dashboard appearance: {"theme":"light|dark|system","palette":"current|coastal|monochrome|orchid"}
  appearance: text("appearance").notNull().default("{}"),
  created_at: text("created_at").notNull(),
  updated_at: text("updated_at").notNull(),
});

// ── users ─────────────────────────────────────────────────────────────────────
export const users = sqliteTable("users", {
  id:                    text("id").primaryKey(),
  username:              text("username").notNull().unique(),
  email:                 text("email").notNull().unique(),
  password_hash:         text("password_hash").notNull(),
  role:                  text("role").notNull().default("viewer"),
  is_active:             integer("is_active", { mode: "boolean" }).notNull().default(true),
  must_change_password:  integer("must_change_password", { mode: "boolean" }).notNull().default(false),
  failed_login_attempts: integer("failed_login_attempts").notNull().default(0),
  locked_until:          text("locked_until"),
  last_login_at:         text("last_login_at"),
  created_by:            text("created_by"),
  created_at:            text("created_at").notNull(),
  updated_at:            text("updated_at").notNull(),
});

// ── sessions ──────────────────────────────────────────────────────────────────
export const sessions = sqliteTable("sessions", {
  id:         text("id").primaryKey(),
  user_id:    text("user_id").notNull().references(() => users.id),
  token_hash: text("token_hash").notNull(),
  expires_at: text("expires_at").notNull(),
  ip:         text("ip").default(""),
  user_agent: text("user_agent").default(""),
  revoked_at: text("revoked_at"),
  created_at: text("created_at").notNull(),
}, (t) => [
  index("idx_sessions_token_hash").on(t.token_hash),
  index("idx_sessions_user_id").on(t.user_id),
  index("idx_sessions_expires_at").on(t.expires_at),
]);

// ── secrets ───────────────────────────────────────────────────────────────────
export const secrets = sqliteTable("secrets", {
  id:           text("id").primaryKey(),
  name:         text("name").notNull().unique(),
  description:  text("description").default(""),
  ciphertext:   text("ciphertext").notNull(),
  iv:           text("iv").notNull(),
  auth_tag:     text("auth_tag").notNull(),
  created_by:   text("created_by"),
  rotated_at:   text("rotated_at"),
  last_used_at: text("last_used_at"),
  created_at:   text("created_at").notNull(),
  // Where the value lives. "aplomb": encrypted in the columns above.
  // "vault": read from an outside vault connection at vault_path (and
  // vault_key within it); the ciphertext columns stay empty.
  source:       text("source").notNull().default("aplomb"),
  vault_id:     text("vault_id"),
  vault_path:   text("vault_path"),
  vault_key:    text("vault_key"),
});

// ── vault_connections ─────────────────────────────────────────────────────────
// Outside secret stores (HashiCorp Vault, AWS Secrets Manager, any HTTP API).
// config holds only non-secret settings; the credential that opens the vault is
// an Aplomb-stored secret referenced by credential_secret_id.
export const vault_connections = sqliteTable("vault_connections", {
  id:                   text("id").primaryKey(),
  name:                 text("name").notNull().unique(),
  kind:                 text("kind").notNull(),
  config:               text("config").notNull().default("{}"),
  credential_secret_id: text("credential_secret_id"),
  created_by:           text("created_by"),
  created_at:           text("created_at").notNull(),
  updated_at:           text("updated_at").notNull(),
});

// ── identity_providers ────────────────────────────────────────────────────────
// Fields for the brokered authorization-code flow (oauthBroker.ts): client_id
// and a reference to the Secrets vault holding the client secret. The
// authorize/token endpoints come from OIDC discovery on the issuer.
export const identity_providers = sqliteTable("identity_providers", {
  id:                  text("id").primaryKey(),
  name:                text("name").notNull(),
  type:                text("type").notNull().default("oidc"),
  issuer:              text("issuer").notNull(),             // no longer globally unique
  jwks_uri:            text("jwks_uri"),
  audience:            text("audience").notNull().default("[]"),
  algorithms:          text("algorithms").notNull().default('["RS256"]'),
  claim_mappings:      text("claim_mappings").notNull().default('{"subject":"sub","email":"email","roles":"groups"}'),
  clock_tolerance_sec: integer("clock_tolerance_sec").notNull().default(60),
  client_id:           text("client_id"),
  client_secret_ref:   text("client_secret_ref"),
  scopes:              text("scopes").notNull().default("openid email profile"),
  is_active:           integer("is_active", { mode: "boolean" }).notNull().default(true),
  created_by:          text("created_by"),
  created_at:          text("created_at").notNull(),
  updated_at:          text("updated_at").notNull(),
}, (t) => [
  // Unique per (issuer, client_id) — allows multiple clients for the same IdP.
  // NULL client_id is treated as a distinct value in SQLite (token-verify-only providers).
  uniqueIndex("identity_providers_issuer_client_unique").on(t.issuer, t.client_id),
]);

// ── host_allowlist ────────────────────────────────────────────────────────────
export const host_allowlist = sqliteTable("host_allowlist", {
  id:          text("id").primaryKey(),
  hostname:    text("hostname").notNull().unique(),
  description: text("description").default(""),
  is_wildcard: integer("is_wildcard", { mode: "boolean" }).notNull().default(false),
  created_by:  text("created_by"),
  created_at:  text("created_at").notNull(),
});

// ── apps ──────────────────────────────────────────────────────────────────────
export const apps = sqliteTable("apps", {
  id:                   text("id").primaryKey(),
  name:                 text("name").notNull(),
  base_path:            text("base_path").notNull().unique(),
  description:          text("description").default(""),
  status:               text("status").notNull().default("draft"),
  deprecated_at:        text("deprecated_at"),
  auth_required:        integer("auth_required", { mode: "boolean" }).notNull().default(true),
  ai_expose:            integer("ai_expose", { mode: "boolean" }).notNull().default(false),
  mode:                 text("mode").notNull().default("prod"),
  // JSON blobs — freely evolving, no migration when new fields added
  app_env:              text("app_env").notNull().default("[]"),
  allowed_provider_ids: text("allowed_provider_ids").notNull().default("[]"),
  // Runtime authentication — see AppScopedSessions-9.md
  auth_mode:            text("auth_mode").notNull().default("bearer"),      // bearer | session | both
  session_method:       text("session_method").notNull().default("both"),   // gateway | identity | both
  session_config:       text("session_config").notNull().default("{}"),     // { cookie_name?, ttl_idle_min, max_age_min, max_sessions_per_user, ua_enforce }
  // Frontend key — pre-shared secret for server-to-server relay authentication.
  // When set, every login/auth/2FA/signup request must carry X-Frontend-Key
  // matching this hash. Prevents unauthorised relays from acting on behalf of users.
  // Stored as argon2 hash; the plaintext is shown once on generation and never stored.
  frontend_key_hash:    text("frontend_key_hash"),
  created_by:           text("created_by"),
  created_at:           text("created_at").notNull(),
  updated_at:           text("updated_at").notNull(),
});

// ── endpoints ─────────────────────────────────────────────────────────────────
export const endpoints = sqliteTable("endpoints", {
  id:             text("id").primaryKey(),
  app_id:         text("app_id").notNull().references(() => apps.id),
  name:           text("name").notNull(),
  description:    text("description").default(""),
  method:         text("method").notNull(),
  path:           text("path").notNull(),
  is_active:      integer("is_active", { mode: "boolean" }).notNull().default(true),
  script_mode:    text("script_mode").notNull().default("none"),
  script_file_id: text("script_file_id"),
  folder:         text("folder"),

  // JSON blobs — request/response schema can grow arbitrarily deep
  path_params:     text("path_params").notNull().default("[]"),
  query_params:    text("query_params").notNull().default("[]"),
  // Argument names that carry the end-user identity (e.g. ["memberId"], ["sub"]).
  // In session mode the gateway forces these to the verified session sub —
  // the LLM's value is discarded. Empty = name-heuristic fallback.
  identity_args:   text("identity_args").notNull().default("[]"),
  request:         text("request").notNull().default("{}"),
  upstream:        text("upstream").notNull().default("{}"),
  output_schema:    text("output_schema").notNull().default("[]"),
  field_mappings:   text("field_mappings").notNull().default("[]"),
  /** When true, upstream returns a root-level array; mappings applied per item */
  output_array_mode: integer("output_array_mode", { mode: "boolean" }).notNull().default(false),
  sample_response:  text("sample_response"),

  created_at: text("created_at").notNull(),
  updated_at: text("updated_at").notNull(),
}, (t) => [
  index("idx_endpoints_app_id").on(t.app_id),
  index("idx_endpoints_app_method").on(t.app_id, t.method),
  uniqueIndex("idx_endpoints_unique").on(t.app_id, t.method, t.path),
]);

// ── app_scripts ───────────────────────────────────────────────────────────────
export const app_scripts = sqliteTable("app_scripts", {
  id:          text("id").primaryKey(),
  app_id:      text("app_id").notNull().references(() => apps.id),
  filename:    text("filename").notNull(),
  language:    text("language").notNull().default("javascript"),
  source:      text("source").notNull().default(""),
  compiled:    text("compiled"),
  description: text("description").default(""),
  folder:      text("folder"),
  created_at:  text("created_at").notNull(),
  updated_at:  text("updated_at").notNull(),
}, (t) => [
  uniqueIndex("idx_app_scripts_unique").on(t.app_id, t.filename),
]);

// ── cors_origins ──────────────────────────────────────────────────────────────
// Operator-configured origins allowed to call runtime API endpoints from browsers.
export const cors_origins = sqliteTable("cors_origins", {
  id:          text("id").primaryKey(),
  origin:      text("origin").notNull().unique(),
  description: text("description").default(""),
  created_by:  text("created_by"),
  created_at:  text("created_at").notNull(),
});

// ── ai_providers ──────────────────────────────────────────────────────────────
// LLM providers configured by the admin in the dashboard (OpenAI-compatible).
// api_key is encrypted at rest with the same crypto as secrets.
export const ai_providers = sqliteTable("ai_providers", {
  id:          text("id").primaryKey(),
  name:        text("name").notNull(),
  base_url:    text("base_url").notNull(),
  model:       text("model").notNull(),
  // Key source — reference to the Secrets vault. Keys are never stored here.
  secret_id:   text("secret_id"),
  is_active:   integer("is_active", { mode: "boolean" }).notNull().default(true),
  created_by:  text("created_by"),
  created_at:  text("created_at").notNull(),
  updated_at:  text("updated_at").notNull(),
});

// ── ai_bots ───────────────────────────────────────────────────────────────────
// Registered chatbot clients. api_key is generated once (shown to admin),
// stored as an argon2 hash. Bots call /__ai/chat and /mcp with X-Bot-Key.
export const ai_bots = sqliteTable("ai_bots", {
  id:            text("id").primaryKey(),
  name:          text("name").notNull(),
  api_key_hash:  text("api_key_hash").notNull(),
  legacy_access: integer("legacy_access", { mode: "boolean" }).notNull().default(false),
  is_active:     integer("is_active", { mode: "boolean" }).notNull().default(true),
  // Deny-by-default bindings — empty = no access until admin assigns
  allowed_app_ids:      text("allowed_app_ids").notNull().default("[]"),
  allowed_provider_ids: text("allowed_provider_ids").notNull().default("[]"),
  // Per-app read/write permissions map: { app_id: { read: bool, write: bool } }
  // Replaces/extends allowed_app_ids — allowed_app_ids is now derived from this map.
  // Auto-migrated from allowed_app_ids to { read: true, write: true } for existing bots.
  app_permissions:      text("app_permissions").notNull().default("{}"),
  // Agent behaviour — injected into the system prompt / enforced in the loop
  rules:         text("rules").notNull().default("[]"),       // JSON string[]
  limits:        text("limits").notNull().default("{}"),      // JSON { max_tool_calls?, max_history_messages?, timeout_ms? }
  persona:       text("persona").notNull().default(""),       // free-text custom instructions
  last_used_at:  text("last_used_at"),
  created_by:    text("created_by"),
  created_at:    text("created_at").notNull(),
});

// ── ai_tool_calls ─────────────────────────────────────────────────────────────
// Audit trail for every AI-initiated tool call, incl. scope violations.
export const ai_tool_calls = sqliteTable("ai_tool_calls", {
  id:          text("id").primaryKey(),
  bot_id:      text("bot_id"),
  bot_name:    text("bot_name").default(""),
  user_id:     text("user_id").default(""),
  tool_name:   text("tool_name").notNull(),
  tool_args:   text("tool_args").notNull().default("{}"),
  outcome:     text("outcome").notNull(),   // ok | tool_error | scope_violation | denied
  detail:      text("detail").default(""),
  latency_ms:  integer("latency_ms").default(0),
  turn_id:     text("turn_id"),
  source:      text("source").notNull().default("historical"),
  app_id:      text("app_id"),
  endpoint_id: text("endpoint_id"),
  created_at:  text("created_at").notNull(),
}, (t) => [
  index("idx_ai_tool_calls_created").on(t.created_at),
  index("ai_tool_calls_turn").on(t.turn_id, t.created_at),
]);

// ── app_sessions ──────────────────────────────────────────────────────────────
// Per-app, per-device end-user sessions (orc_sid cookies).
// Deliberately NO unique on (app_id, sub) — multi-device by design.
// Two clocks: idle_expires_at (sliding) + absolute_expires_at (hard cap).
export const app_sessions = sqliteTable("app_sessions", {
  id:                   text("id").primaryKey(),          // random 32B — cookie value
  app_id:               text("app_id").notNull().references(() => apps.id),
  sub:                  text("sub").notNull(),            // member/user ID
  email:                text("email"),
  issuer:               text("issuer").notNull(),         // 'gateway:<app_id>' or IdP issuer
  device_label:         text("device_label").notNull(),
  ua_hash:              text("ua_hash").notNull(),        // sha256(User-Agent) — enforceable fingerprint
  last_seen_ip:         text("last_seen_ip"),             // metadata only — never a gate
  // IdP access token, encrypted at rest with the secrets key — never returned to clients
  idp_token_ct:         text("idp_token_ct"),
  idp_token_iv:         text("idp_token_iv"),
  idp_token_tag:        text("idp_token_tag"),
  // Bot IDs bound to the app at login time (embedded per user decision)
  bot_snapshot:         text("bot_snapshot").notNull().default("[]"),
  idle_expires_at:      text("idle_expires_at").notNull(),
  absolute_expires_at:  text("absolute_expires_at").notNull(),
  last_active_at:       text("last_active_at").notNull(),
  revoked_at:           text("revoked_at"),
  created_at:           text("created_at").notNull(),
}, (t) => [
  index("idx_app_sessions_app_sub").on(t.app_id, t.sub),
  index("idx_app_sessions_idle_expires").on(t.idle_expires_at),
  index("idx_app_sessions_absolute_expires").on(t.absolute_expires_at),
]);

// ── app_users ─────────────────────────────────────────────────────────────────
// Per-app gateway-auth users. Completely disjoint from `users` (dashboard admins):
// each login path queries only its own table, so neither can authenticate to the
// other's zone.
export const app_users = sqliteTable("app_users", {
  id:            text("id").primaryKey(),
  app_id:        text("app_id").notNull().references(() => apps.id),
  username:      text("username").notNull(),
  email:         text("email").notNull(),
  password_hash: text("password_hash").notNull(),
  sub:           text("sub").notNull(),        // principal sub (e.g. member ID MED2026...)
  display_name:  text("display_name"),
  is_active:     integer("is_active", { mode: "boolean" }).notNull().default(true),
  // Sticky login method — fixed at creation, never crosses over:
  //   'gateway'  → username/password only (see identity-provider-login spec)
  //   'identity' → IdP redirect only (no password is ever stored)
  auth_method:          text("auth_method").notNull().default("gateway"),
  identity_provider_id: text("identity_provider_id"),  // set when auth_method = 'identity'
  idp_sub:              text("idp_sub"),               // IdP sub claim (unique per provider+app)
  // Email ownership proof. Gateway users verify via token email; identity users
  // are trusted when the IdP asserts email_verified on the ID token.
  email_verified_at:           text("email_verified_at"),
  phone_verified_at:           text("phone_verified_at"),
  email_verification_token_hash: text("email_verification_token_hash"),
  verification_token_expires_at: text("verification_token_expires_at"),
  last_login_at:  text("last_login_at"),
  // ── Username-level lockout (brute-force defence independent of IP) ──────────
  // Counts consecutive failures against this account regardless of source IP.
  // Lockout thresholds are configured per app in session_config.
  failed_login_attempts: integer("failed_login_attempts").notNull().default(0),
  locked_until:          text("locked_until"),   // ISO timestamp; null = not locked
  // ── Two-factor auth (user-based; see Features/TwoFactorAuth-11.md) ─────────
  // 'off' (default) | 'enabled' (user opted in) | 'enforced' (admin required)
  twofa_status:   text("twofa_status").notNull().default("off"),
  // Set at enrollment: 'totp' | 'email_otp'
  twofa_method:   text("twofa_method"),
  // TOTP secret, AES-256-GCM encrypted at rest (same crypto as secrets vault)
  totp_secret_ct: text("totp_secret_ct"),
  totp_secret_iv: text("totp_secret_iv"),
  totp_secret_tag: text("totp_secret_tag"),
  // Replay protection: last used RFC-6238 timestep
  totp_last_timestep: integer("totp_last_timestep"),
  twofa_enrolled_at: text("twofa_enrolled_at"),
  created_at:    text("created_at").notNull(),
  updated_at:    text("updated_at").notNull(),
}, (t) => [
  uniqueIndex("app_users_app_username_unique").on(t.app_id, t.username),
  uniqueIndex("app_users_app_email_unique").on(t.app_id, t.email),
  uniqueIndex("app_users_app_idp_sub_unique").on(t.app_id, t.identity_provider_id, t.idp_sub),
]);

// ── login_challenges ──────────────────────────────────────────────────────────
// Step-up state between password (factor 1) and factor 2 during gateway login,
// plus enrollment confirmations. One row per login attempt that needs 2FA.
// pending_hash = SHA-256 of the HMAC-signed pending token given to the client;
// code_hash = SHA-256 of the email-OTP code (null for TOTP challenges).
export const login_challenges = sqliteTable("login_challenges", {
  id:           text("id").primaryKey(),
  app_id:       text("app_id").notNull().references(() => apps.id),
  user_id:      text("user_id").notNull().references(() => app_users.id),
  kind:         text("kind").notNull(),          // 'login' | 'enroll'
  method:       text("method"),                  // 'totp' | 'email_otp'
  pending_hash: text("pending_hash").notNull(),
  code_hash:    text("code_hash"),
  expires_at:   text("expires_at").notNull(),
  last_sent_at: text("last_sent_at"),            // email-OTP resend throttle
  attempts:     integer("attempts").notNull().default(0),
  consumed_at:  text("consumed_at"),
  created_at:   text("created_at").notNull(),
}, (t) => [
  index("idx_login_challenges_user").on(t.user_id),
  index("idx_login_challenges_expires").on(t.expires_at),
]);

// ── mail_senders / mail_routes ────────────────────────────────────────────────
// Multiple named SMTP senders (BYO credentials — Gmail app password, SES SMTP,
// Postmark, …). Passwords live in the Secrets vault (password_ref) and are
// resolved only at send time.
//
// mail_routes maps a mail purpose ("verification", future "otp",
// "notification", …) to a sender. Rows with app_id NULL are org-level defaults;
// app-specific rows override them per app. Lookup: app route first, then org.
export const mail_senders = sqliteTable("mail_senders", {
  id:            text("id").primaryKey(),
  name:          text("name").notNull().unique(),
  host:          text("host").notNull(),
  port:          integer("port").notNull().default(587),
  secure:        integer("secure", { mode: "boolean" }).notNull().default(false),
  username:      text("username").notNull().default(""),
  password_ref:  text("password_ref"),        // secrets vault id
  from_address:  text("from_address").notNull(),
  from_name:     text("from_name").notNull().default(""),
  is_active:     integer("is_active", { mode: "boolean" }).notNull().default(true),
  updated_by:    text("updated_by"),
  created_at:    text("created_at").notNull(),
  updated_at:    text("updated_at").notNull(),
});

export const mail_routes = sqliteTable("mail_routes", {
  id:         text("id").primaryKey(),
  purpose:    text("purpose").notNull(),      // "verification" | future purposes
  app_id:     text("app_id"),                 // NULL = org-level default route
  sender_id:  text("sender_id").notNull().references(() => mail_senders.id),
  created_at: text("created_at").notNull(),
  updated_at: text("updated_at").notNull(),
}, (t) => [
  uniqueIndex("mail_routes_purpose_app_unique").on(t.purpose, t.app_id),
]);

// ── version_history ───────────────────────────────────────────────────────────
export const version_history = sqliteTable("version_history", {
  id:          text("id").primaryKey(),
  app_id:      text("app_id").notNull().references(() => apps.id),
  change_type: text("change_type").notNull(),
  changed_by:  text("changed_by").notNull().default("{}"),
  description: text("description").default(""),
  snapshot:    text("snapshot").notNull().default("{}"),
  created_at:  text("created_at").notNull(),
}, (t) => [
  index("idx_version_history_app").on(t.app_id, t.created_at),
]);

// ── Type exports ──────────────────────────────────────────────────────────────
export type Organization     = typeof organization.$inferSelect;
export type NewOrganization  = typeof organization.$inferInsert;
export type User             = typeof users.$inferSelect;
export type NewUser          = typeof users.$inferInsert;
export type Session          = typeof sessions.$inferSelect;
export type NewSession       = typeof sessions.$inferInsert;
export type Secret           = typeof secrets.$inferSelect;
export type NewSecret        = typeof secrets.$inferInsert;
export type VaultConnection  = typeof vault_connections.$inferSelect;
export type IdentityProvider    = typeof identity_providers.$inferSelect;
export type NewIdentityProvider = typeof identity_providers.$inferInsert;
export type HostAllowlist    = typeof host_allowlist.$inferSelect;
export type NewHostAllowlist = typeof host_allowlist.$inferInsert;
export type App              = typeof apps.$inferSelect;
export type NewApp           = typeof apps.$inferInsert;
export type Endpoint         = typeof endpoints.$inferSelect;
export type NewEndpoint      = typeof endpoints.$inferInsert;
export type AppScript        = typeof app_scripts.$inferSelect;
export type NewAppScript     = typeof app_scripts.$inferInsert;
// ── app_db_connections ────────────────────────────────────────────────────────
// Named database connection registry per app. Stores type, host, database, and
// a reference to the Secrets vault for the password. Full URL assembled at runtime.

export const app_db_connections = sqliteTable("app_db_connections", {
  id:         text("id").primaryKey(),
  app_id:     text("app_id").notNull().references(() => apps.id),
  name:       text("name").notNull(),
  db_type:    text("db_type").notNull(),   // "mongodb" | "postgresql" | "mysql"
  host:       text("host").notNull(),      // "localhost:27017" or "host:port"
  database:   text("database").notNull(),  // database / default-db name
  username:   text("username"),
  secret_id:  text("secret_id"),           // secrets.id — password resolved at runtime
  options:    text("options").notNull().default("{}"),  // extra driver options JSON
  created_by: text("created_by"),
  created_at: text("created_at").notNull(),
  updated_at: text("updated_at").notNull(),
}, (t) => [
  uniqueIndex("idx_app_db_connections_unique").on(t.app_id, t.name),
  index("idx_app_db_connections_app").on(t.app_id),
]);

export type AppDbConnection    = typeof app_db_connections.$inferSelect;
export type NewAppDbConnection = typeof app_db_connections.$inferInsert;

export type VersionHistory   = typeof version_history.$inferSelect;
export type NewVersionHistory = typeof version_history.$inferInsert;
export type CorsOrigin       = typeof cors_origins.$inferSelect;
export type NewCorsOrigin    = typeof cors_origins.$inferInsert;
export type AiProvider       = typeof ai_providers.$inferSelect;
export type NewAiProvider    = typeof ai_providers.$inferInsert;
export type AiBot            = typeof ai_bots.$inferSelect;
export type NewAiBot         = typeof ai_bots.$inferInsert;
export type AiToolCall       = typeof ai_tool_calls.$inferSelect;
export type NewAiToolCall    = typeof ai_tool_calls.$inferInsert;
export type AppSession       = typeof app_sessions.$inferSelect;
export type NewAppSession    = typeof app_sessions.$inferInsert;
export type AppUser          = typeof app_users.$inferSelect;
export type NewAppUser       = typeof app_users.$inferInsert;
export type LoginChallenge   = typeof login_challenges.$inferSelect;
export type NewLoginChallenge = typeof login_challenges.$inferInsert;
export type MailSender       = typeof mail_senders.$inferSelect;
export type NewMailSender    = typeof mail_senders.$inferInsert;
export type MailRoute        = typeof mail_routes.$inferSelect;
export type NewMailRoute     = typeof mail_routes.$inferInsert;

export const ai_businesses = sqliteTable("ai_businesses", {
  id: text("id").primaryKey(),
  name: text("name").notNull().unique(),
});

// Creatives: reusable HTML and CSS templates (widget designs, emails). Built-in ones live in code (creatives/bundled.ts).
export const creative_templates = sqliteTable("creative_templates", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(),  // "widget" | "email"
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),  // how scripts refer to it: ctx.templates.render("welcome", ...)
  description: text("description").notNull().default(""),
  content: text("content").notNull(),  // JSON: widget {html, css}; email {subject, html, css, text}
  created_at: text("created_at").notNull(),
  updated_at: text("updated_at").notNull(),
});

export const ai_agent_settings = sqliteTable("ai_agent_settings", {
  agent_id: text("agent_id").primaryKey().references(() => ai_bots.id, { onDelete: "cascade" }),
  business_id: text("business_id").references(() => ai_businesses.id, { onDelete: "restrict" }),
  settings: text("settings").notNull(),
});

export const ai_knowledge_documents = sqliteTable("ai_knowledge_documents", {
  id: text("id").primaryKey(),
  business_id: text("business_id").references(() => ai_businesses.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  content: text("content").notNull(),
  source_name: text("source_name"),
  chunks: text("chunks"),
  visibility: text("visibility", { enum: ["public", "authenticated"] }).notNull(),
  approved_for_agents: integer("approved_for_agents", { mode: "boolean" }).notNull().default(false),
  updated_at: text("updated_at"),
}, table => [index("ai_knowledge_business").on(table.business_id, table.visibility)]);

export const ai_speech_providers = sqliteTable("ai_speech_providers", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  kind: text("kind", { enum: ["stt", "tts"] }).notNull(),
  driver: text("driver").notNull().default(""),
  is_active: integer("is_active", { mode: "boolean" }).notNull().default(true),
  base_url: text("base_url").notNull(),
  model: text("model").notNull(),
  secret_id: text("secret_id").references(() => secrets.id, { onDelete: "restrict" }),
});

export const ai_agent_deployments = sqliteTable("ai_agent_deployments", {
  id: text("id").primaryKey(),
  agent_id: text("agent_id").notNull().references(() => ai_bots.id, { onDelete: "cascade" }),
  settings: text("settings").notNull(),
}, table => [index("ai_deployments_agent").on(table.agent_id)]);

export const ai_deployment_grants = sqliteTable("ai_deployment_grants", {
  token_hash: text("token_hash").primaryKey(),
  deployment_id: text("deployment_id").notNull().references(() => ai_agent_deployments.id, { onDelete: "cascade" }),
  origin: text("origin").notNull(),
  kind: text("kind", { enum: ["session", "verification"] }).notNull(),
  subject: text("subject").notNull(),
  expires_at: integer("expires_at").notNull(),
}, table => [index("ai_grants_expiry").on(table.expires_at)]);

export const installation_license = sqliteTable("installation_license", {
  id: text("id").primaryKey().references(() => organization.id, { onDelete: "cascade" }),
  token: text("token").notNull(),
});

export const monthly_usage = sqliteTable("monthly_usage", {
  period: text("period").notNull(),
  meter: text("meter").notNull(),
  units: integer("units").notNull(),
}, table => [primaryKey({ columns: [table.period, table.meter] })]);

export const ai_voice_sessions = sqliteTable("ai_voice_sessions", {
  id: text("id").primaryKey(),
  deployment_id: text("deployment_id").notNull().references(() => ai_agent_deployments.id, { onDelete: "cascade" }),
  origin: text("origin").notNull(),
  app_session_id: text("app_session_id").references(() => app_sessions.id, { onDelete: "cascade" }),
  verification_hash: text("verification_hash").references(() => ai_deployment_grants.token_hash, { onDelete: "set null" }),
  language: text("language"),
  expires_at: integer("expires_at").notNull(),
  started_at: integer("started_at"),
  usage_period: text("usage_period"),
  charged_minutes: integer("charged_minutes").notNull().default(0),
}, table => [index("ai_voice_expiry").on(table.expires_at)]);

export const activity_events = sqliteTable("activity_events", {
  id: text("id").primaryKey(),
  kind: text("kind", { enum: ["api", "agent"] }).notNull(),
  source: text("source").notNull(),
  app_id: text("app_id"),
  app_name: text("app_name"),
  agent_id: text("agent_id"),
  agent_name: text("agent_name"),
  deployment_id: text("deployment_id"),
  target: text("target").notNull(),
  outcome: text("outcome").notNull(),
  status: integer("status"),
  duration_ms: integer("duration_ms").notNull(),
  question: text("question"),
  answer: text("answer"),
  started_at: text("started_at"),
  timing: text("timing").notNull().default("[]"),
  response_ms: integer("response_ms"),
  voice_session_id: text("voice_session_id"),
  voice_outcome: text("voice_outcome"),
  created_at: text("created_at").notNull(),
}, table => [
  index("activity_events_created").on(table.created_at, table.id),
  index("activity_events_voice_session").on(table.voice_session_id, table.created_at),
]);

export const logging_policy = sqliteTable("logging_policy", {
  id: integer("id").primaryKey(),
  settings: text("settings").notNull(),
});

export const gateway_logs = sqliteTable("gateway_logs", {
  id: text("id").primaryKey(),
  request_id: text("request_id").notNull(),
  category: text("category").notNull(),
  direction: text("direction").notNull(),
  target: text("target").notNull(),
  method: text("method"),
  status: integer("status"),
  outcome: text("outcome").notNull(),
  started_at: text("started_at").notNull(),
  duration_ms: integer("duration_ms").notNull(),
  rule_id: text("rule_id"),
  rule_name: text("rule_name"),
  detail: text("detail").notNull().default("{}"),
}, t => [
  index("idx_gateway_logs_time").on(t.started_at, t.id),
  index("idx_gateway_logs_request").on(t.request_id, t.started_at),
  index("idx_gateway_logs_category").on(t.category, t.started_at),
  index("idx_gateway_logs_rule").on(t.rule_id, t.started_at, t.id),
]);
