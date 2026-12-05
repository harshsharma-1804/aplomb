import { useEffect, useState, useRef, type FormEvent } from "react";
import { api } from "../../../api/client";
import { Badge, Btn, Card, ErrorBanner, Field, SectionHead, Spinner } from "../../../components";

interface LicenseStatus {
  installation_id: string | null;
  status: "active" | "grace" | "expired" | "unlicensed" | "invalid";
  plan: string | null;
  features: string[];
  gateway_enabled: boolean;
  issuer_url: string | null;
  expires_at: string | null;
  grace_until: string | null;
  usage: { meter: string; period: string; units: number; limit: number | null }[];
}

const LABELS: Record<string, string> = {
  agent_chat: "Agent Chat", browser_voice: "Browser Voice", telephony: "Telephony",
  gateway_requests: "Gateway requests", agent_turns: "Agent turns",
  browser_voice_minutes: "Browser voice minutes", telephony_minutes: "Telephony minutes",
};
const path = "/__config/admin/license";

export function LicenseTab() {
  const [license, setLicense] = useState<LicenseStatus | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [uploaded, setUploaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    api.get<LicenseStatus>(path).then(setLicense).catch(error => setError(String(error)));
  }, []);

  async function install(event: FormEvent) {
    event.preventDefault();
    if (!file) return;
    if (file.size > 24000) { setError("Choose a signed license file under 24 KB."); return; }
    setBusy(true);
    setUploaded(false);
    try {
      setLicense(await api.put<LicenseStatus>(path, { file: await file.text() }));
      setFile(null);
      if (fileInput.current) fileInput.current.value = "";
      setUploaded(true);
      setError("");
    } catch (error) { setError(String(error)); }
    finally { setBusy(false); }
  }

  const issuerLink = license?.issuer_url ? new URL(license.issuer_url) : null;
  if (issuerLink && license?.installation_id) issuerLink.searchParams.set("installation_id", license.installation_id);

  return <div className="ui-stack">
    {error && <ErrorBanner message={error} />}
    {!license && !error && <Spinner />}
    {license && <>
      <Card>
        <SectionHead title={license.plan ?? "Installation license"} action={<Badge text={license.status} />} />
        <div className="ui-card__body ui-stack">
          <div><strong>Installation ID</strong><div><code>{license.installation_id}</code></div></div>
          <div><strong>Capabilities</strong><div>{[...(license.gateway_enabled ? ["API Gateway"] : []), ...license.features.map(feature => LABELS[feature] ?? feature)].join(" · ") || "No capabilities enabled"}</div></div>
          {license.expires_at && <div><strong>Expires</strong><div>{new Date(license.expires_at).toLocaleString()}</div></div>}
          {license.grace_until && license.grace_until !== license.expires_at && <div><strong>Publishing grace ends</strong><div>{new Date(license.grace_until).toLocaleString()}</div></div>}
          <form className="ui-stack" onSubmit={install}>
            <Field label="Signed license file" hint="Send your installation ID to your license issuer and upload the signed JSON file you receive.">
              <input className="ui-input" type="file" required ref={fileInput} accept=".json,application/json"
                disabled={busy} onChange={event => { setFile(event.target.files?.[0] ?? null); setUploaded(false); setError(""); }} />
            </Field>
            <div className="ui-row" style={{ flexWrap: "wrap" }}>
              <Btn type="submit" disabled={busy || !file}>{busy ? "Verifying…" : "Upload license"}</Btn>
              {issuerLink && <a href={issuerLink.href} target="_blank" rel="noopener noreferrer">Open license issuer</a>}
              {uploaded && <span role="status">License verified and applied.</span>}
            </div>
          </form>
        </div>
      </Card>
      <Card>
        <SectionHead title={`Usage · ${license.usage[0]?.period ?? ""} UTC`} />
        <div className="ui-card__body ui-stack">
          {license.usage.map(row => <div className="ui-row" key={row.meter}>
            <strong className="ui-grow">{LABELS[row.meter] ?? row.meter}</strong>
            <span>{row.units.toLocaleString()} / {row.limit === null ? "Unlimited" : row.limit.toLocaleString()}</span>
          </div>)}
        </div>
      </Card>
    </>}
  </div>;
}
