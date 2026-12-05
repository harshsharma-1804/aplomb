import { createPrivateKey, randomUUID, sign, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";

const bind = process.env.LICENSE_ISSUER_BIND ?? "127.0.0.1";
const port = Number(process.env.LICENSE_ISSUER_PORT ?? 3105);
const accessToken = process.env.LICENSE_ISSUER_ACCESS_TOKEN ?? "";
const keyFile = process.env.LICENSE_ISSUER_PRIVATE_KEY_FILE;
if (!keyFile) throw new Error("Set LICENSE_ISSUER_PRIVATE_KEY_FILE.");
if ((!["127.0.0.1", "::1"].includes(bind) || accessToken) && accessToken.length < 32) {
  throw new Error("A configured access token, or a non-loopback bind, requires an access token with at least 32 characters.");
}
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Set a valid LICENSE_ISSUER_PORT.");
const key = createPrivateKey(readFileSync(keyFile));
if (key.asymmetricKeyType !== "rsa" || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) {
  throw new Error("Use an RSA signing key of at least 2048 bits.");
}
const index = readFileSync(new URL("./index.html", import.meta.url));
const features = ["agent_chat", "browser_voice", "telephony"];
const meters = ["gateway_requests", "agent_turns", "browser_voice_minutes", "telephony_minutes"];
const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
const allowedHosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`]);

function json(res, status, payload) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(payload));
}

function authorize(value = "") {
  if (!accessToken) return true;
  let candidate = "";
  if (value.startsWith("Bearer ")) candidate = value.slice(7);
  if (value.startsWith("Basic ")) {
    const decoded = Buffer.from(value.slice(6), "base64").toString("utf8");
    if (decoded.startsWith("issuer:")) candidate = decoded.slice(7);
  }
  const a = Buffer.from(candidate), b = Buffer.from(accessToken);
  return a.length === b.length && timingSafeEqual(a, b);
}

function issue(body) {
  const { installation_id, plan, gateway_enabled = true, features: requested, limits = {}, expires_at, grace_days = 0 } = body;
  const expires = Math.floor(Date.parse(expires_at) / 1000);
  if (typeof installation_id !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(installation_id)
    || typeof plan !== "string" || !plan.trim() || plan.length > 100 || typeof gateway_enabled !== "boolean"
    || !Array.isArray(requested) || requested.some(feature => !features.includes(feature))
    || !limits || typeof limits !== "object" || Array.isArray(limits)
    || Object.entries(limits).some(([meter, units]) => !meters.includes(meter) || !Number.isSafeInteger(units) || units < 0)
    || !Number.isSafeInteger(expires) || expires <= Math.floor(Date.now() / 1000) || expires > 253402300799
    || !Number.isInteger(grace_days) || grace_days < 0 || grace_days > 365 || expires + grace_days * 86400 > 253402300799) {
    throw new Error("Enter a valid installation ID, plan, expiry, services, and whole-number allowances.");
  }
  const claims = {
    iss: "aplomb-licensing", aud: "aplomb-self-hosted", sub: installation_id, jti: randomUUID(),
    plan: plan.trim(), gateway_enabled, features: [...new Set(requested)], limits,
    exp: expires, grace_until: expires + grace_days * 86400,
  };
  const unsigned = `${encode({ alg: "RS256", typ: "JWT" })}.${encode(claims)}`;
  return { format: "aplomb-license/v1", token: `${unsigned}.${sign("RSA-SHA256", Buffer.from(unsigned), key).toString("base64url")}` };
}

createServer(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  if (!allowedHosts.has(req.headers.host) || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) {
    return json(res, 403, { error: "The sample issuer only accepts localhost requests." });
  }
  if (!authorize(req.headers.authorization)) {
    res.setHeader("WWW-Authenticate", 'Basic realm="Aplomb License Issuer"');
    return json(res, 401, { error: "License issuer authentication required." });
  }
  if (req.method === "GET" && new URL(req.url, `http://${req.headers.host}`).pathname === "/") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(index);
  }
  if (req.method !== "POST" || req.url !== "/licenses") return json(res, 404, { error: "Unknown issuer route." });
  if (req.headers["content-type"]?.split(";")[0] !== "application/json") return json(res, 415, { error: "Send application/json." });

  try {
    const parts = [];
    let bytes = 0;
    for await (const part of req) {
      bytes += part.length;
      if (bytes > 16000) return json(res, 413, { error: "License request is too large." });
      parts.push(part);
    }
    const payload = JSON.parse(Buffer.concat(parts).toString("utf8"));
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Send a license request object.");
    const file = issue(payload);
    res.setHeader("Content-Disposition", 'attachment; filename="aplomb-license.json"');
    return json(res, 201, file);
  } catch (error) { return json(res, 400, { error: error instanceof SyntaxError ? "Invalid request JSON." : error.message }); }
}).listen(port, bind, () => console.log(`License issuer listening on http://localhost:${port}`));
