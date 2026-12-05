import { useEffect, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowDown, ArrowUp, Plus, RefreshCw, Search, Settings2, Trash2 } from "lucide-react";
import { api } from "../../api/client";
import { Badge, Btn, ErrorBanner, Field, Modal, Spinner } from "../../components";
import { FilterButton, FilterChip, FilterDialog } from "../../components/FilterControls";
import { useBreadcrumb } from "../../components/BreadcrumbContext";
import { path, categories, directions, modes, type Category, type Direction, type Mode, type Log } from "./loggingData";
import "./logging.css";

type RuleSet = {
  id: string;
  name: string;
  enabled: boolean;
  target_prefix: string;
  directions: Direction[];
  categories: Partial<Record<Category, Mode>>;
};
type Policy = {
  enabled: boolean;
  retention_days: number;
  max_body_kb: number;
  rules: RuleSet[];
};
type LogFilters = { category: Category | ""; direction: Direction | ""; ruleId: string; failed: boolean; withBody: boolean };
const defaultFilters: LogFilters = { category: "", direction: "", ruleId: "", failed: false, withBody: false };
export function LoggingPage() {
  useBreadcrumb("/logging", [{ label: "Logging" }]);
  const [policy, setPolicy] = useState<Policy>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [data, setData] = useState<{ rows: Log[]; has_more: boolean }>();
  const [error, setError] = useState("");
  const [policyError, setPolicyError] = useState("");
  const [location, setLocation] = useSearchParams();
  const search = (location.get("q") ?? "").slice(0, 120);
  const rawCategory = location.get("category");
  const rawDirection = location.get("direction");
  const rawRuleId = location.get("rule_id") ?? "";
  const rawRequestId = location.get("request_id") ?? "";
  const filters: LogFilters = {
    category: rawCategory && Object.prototype.hasOwnProperty.call(categories, rawCategory) ? rawCategory as Category : "",
    direction: rawDirection && Object.prototype.hasOwnProperty.call(directions, rawDirection) ? rawDirection as Direction : "",
    ruleId: /^[\w-]{1,64}$/.test(rawRuleId) ? rawRuleId : "",
    failed: location.get("failed") === "true",
    withBody: location.get("with_body") === "true",
  };
  const requestId = /^[a-f\d-]{36}$/i.test(rawRequestId) ? rawRequestId : "";
  const parsedPage = Number(location.get("page") ?? 1);
  const page = Number.isInteger(parsedPage) && parsedPage >= 1 && parsedPage <= 2000 ? parsedPage : 1;
  const listQuery = location.toString();
  const returnTo = listQuery ? "/logging?" + listQuery : "/logging";
  const [showFilters, setShowFilters] = useState(false);
  const [input, setInput] = useState(search);
  useEffect(() => setInput(search), [search]);
  const [revision, refresh] = useState(0);

  const { category, direction, ruleId, failed, withBody } = filters;
  const filterCount = Object.values(filters).filter(Boolean).length;
  const rules = policy?.rules ?? [];
  const openCapture = location.get("capture") === "true";
  function closeCapture() { setSettingsOpen(false); if (openCapture) updateQuery({ capture: "" }); }

  function updateQuery(patch: Record<string, string | number | boolean>) {
    const next = new URLSearchParams(location);
    for (const [key, value] of Object.entries(patch)) {
      if (value && !(key === "page" && value === 1)) next.set(key, String(value));
      else next.delete(key);
    }
    setLocation(next, { replace: true });
  }

  function applyFilters(value: LogFilters) {
    updateQuery({ category: value.category, direction: value.direction, rule_id: value.ruleId, failed: value.failed, with_body: value.withBody, page: 1 });
  }

  useEffect(() => {
    let current = true;
    setPolicyError("");
    api.get<Policy>(`${path}/settings`).then(result => { if (current) setPolicy(result); })
      .catch(err => { if (current) setPolicyError(String(err)); });
    return () => { current = false; };
  }, [revision]);

  useEffect(() => {
    let current = true;
    setData(undefined);
    setError("");
    const query = new URLSearchParams({ page: String(page) });
    if (category) query.set("category", category);
    if (direction) query.set("direction", direction);
    if (search) query.set("q", search);
    if (ruleId) query.set("rule_id", ruleId);
    if (requestId) query.set("request_id", requestId);
    if (failed) query.set("failed", "true");
    if (withBody) query.set("with_body", "true");
    api.get<NonNullable<typeof data>>(`${path}?${query}`).then(value => { if (current) setData(value); })
      .catch(err => { if (current) setError(String(err)); });
    return () => { current = false; };
  }, [category, direction, failed, page, requestId, revision, ruleId, search, withBody]);

  return <div className="app-page">
    <div className="ui-pagehead ui-row logging-header">
      <div><h1>Logging</h1><p className="ui-muted">Inspect captured gateway requests, downstream responses, and internal calls.</p></div>
      <div className="ui-row">
        <Btn variant="secondary" onClick={() => refresh(value => value + 1)}><RefreshCw />Refresh</Btn>
        <Btn onClick={() => setSettingsOpen(true)} disabled={!policy}><Settings2 />Capture settings</Btn>
      </div>
    </div>
    <div className="ui-page__body ui-stack logging-body">
      {policyError && <ErrorBanner message={policyError} />}
      {policy?.enabled && !policy.rules.some(rule => rule.enabled && Object.values(rule.categories).some(mode => mode === "full" || mode === "request" || mode === "response"))
        && <div className="ui-callout ui-callout--neutral"><span>Capture rules currently save metadata. Set a rule to <strong>Both bodies</strong> to include payloads in new logs.</span></div>}
      <div className="logging-list-toolbar">
        {policy && <div className="ui-row logging-toolbar">
          <Badge text={policy.enabled ? "Capture enabled" : "Capture disabled"} />
          <span className="ui-muted">Retention · {policy.retention_days} days</span>
          <span className="ui-muted">{rules.length} {rules.length === 1 ? "rule set" : "rule sets"}</span>
        </div>}
        <div className="filter-toolbar-actions">
          <form className="filter-toolbar-search" onSubmit={event => { event.preventDefault(); updateQuery({ q: input.trim(), page: 1 }); }}>
            <div className="ui-search"><Search aria-hidden="true" /><input className="ui-input" type="search" aria-label="Search log target"
              placeholder="Search target" value={input} maxLength={120}
              onChange={event => { setInput(event.target.value); if (!event.target.value) { updateQuery({ q: "", page: 1 }); } }} /></div>
            <Btn type="submit" variant="secondary">Search</Btn>
          </form>
          <FilterButton count={filterCount} open={showFilters} onClick={() => setShowFilters(true)} />
        </div>
      </div>
      {(filterCount > 0 || requestId) && <div className="filter-chips" role="group" aria-label="Applied log filters">
        {category && <FilterChip removeLabel={`Remove category filter: ${categories[category]}`}
          onRemove={() => applyFilters({ ...filters, category: "" })}>{categories[category]}</FilterChip>}
        {direction && <FilterChip removeLabel={`Remove direction filter: ${directions[direction]}`}
          onRemove={() => applyFilters({ ...filters, direction: "" })}>{directions[direction]}</FilterChip>}
        {ruleId && <FilterChip removeLabel="Remove rule set filter" onRemove={() => applyFilters({ ...filters, ruleId: "" })}>
          {rules.find(rule => rule.id === ruleId)?.name ?? "Removed rule set"}
        </FilterChip>}
        {failed && <FilterChip removeLabel="Remove unsuccessful only filter"
          onRemove={() => applyFilters({ ...filters, failed: false })}>Unsuccessful only</FilterChip>}
        {withBody && <FilterChip removeLabel="Remove captured bodies filter"
          onRemove={() => applyFilters({ ...filters, withBody: false })}>Has a captured body</FilterChip>}
        {requestId && <FilterChip removeLabel="Clear request filter" onRemove={() => { updateQuery({ request_id: "", page: 1 }); }}>
          Request <code>{requestId}</code>
        </FilterChip>}
      </div>}
      {error && <ErrorBanner message={error} />}
      {!data && !error && <Spinner />}
      {data && <div className="ui-card app-card logging-results">
        {data.rows.length ? <div className="logging-results__scroll" tabIndex={0} role="region" aria-label="Captured log entries">
          <table className="ui-table">
          <thead><tr><th>Target</th><th>Category</th><th>Direction</th><th>Rule set</th><th>Outcome</th><th>Duration</th><th>Started</th><th aria-label="Details" /></tr></thead>
          <tbody>{data.rows.map(row => <tr key={row.id}>
            <td className="logging-target">
              <strong>{row.method && `${row.method} `}{row.target}</strong>
              {Boolean(row.has_request_body || row.has_response_body) && <div className="logging-target__bodies ui-muted">
                {row.has_request_body && row.has_response_body ? "Request and response bodies" : row.has_request_body ? "Request body" : "Response body"}
              </div>}
            </td>
            <td>{categories[row.category]}</td><td>{directions[row.direction]}</td><td>{row.rule_name ?? "—"}</td>
            <td><Badge text={row.status == null ? row.outcome : `${row.status} · ${row.outcome}`} /></td>
            <td>{row.duration_ms.toLocaleString()} ms</td><td>{new Date(row.started_at).toLocaleString()}</td>
            <td><Link className="ui-btn ui-btn--quiet ui-btn--sm" to={"/logging/" + row.id} state={{ returnTo }}>Details</Link></td>
          </tr>)}</tbody>
        </table></div> : <p className="ui-card__body ui-muted">{policy?.enabled || filterCount > 0 || requestId || search ? "No captured logs match these filters." : "No saved logs. Enable capture in Capture settings."}</p>}
        {(page > 1 || data.has_more) && <div className="ui-card__foot ui-row logging-results__pagination">
          <Btn size="sm" variant="secondary" disabled={page < 2} onClick={() => updateQuery({ page: page - 1 })}>Previous</Btn>
          <span>Page {page}</span>
          <Btn size="sm" variant="secondary" disabled={!data.has_more} onClick={() => updateQuery({ page: page + 1 })}>Next</Btn>
        </div>}
      </div>}
    </div>
    {showFilters && <LoggingFilterDialog value={filters} rules={rules} onClose={() => setShowFilters(false)}
      onApply={value => { applyFilters(value); setShowFilters(false); }} />}
    {(settingsOpen || openCapture) && policy && <CaptureSettings initial={policy} onClose={closeCapture}
      onSave={value => { setPolicy(value); setSettingsOpen(false); updateQuery({ page: 1, capture: "" }); refresh(old => old + 1); }} />}
  </div>;
}

function LoggingFilterDialog({ value, rules, onClose, onApply }: {
  value: LogFilters; rules: RuleSet[]; onClose: () => void; onApply: (value: LogFilters) => void;
}) {
  const [draft, setDraft] = useState(value);
  return <FilterDialog title="Logging filters" canReset={Object.values(draft).some(Boolean)}
    onReset={() => setDraft(defaultFilters)} onClose={onClose} onApply={() => onApply(draft)}>
    <Field label="Category">
      <select className="ui-select" value={draft.category}
        onChange={event => setDraft({ ...draft, category: event.target.value as LogFilters["category"] })}>
        <option value="">All categories</option>
        {Object.entries(categories).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
    </Field>
    <Field label="Direction">
      <select className="ui-select" value={draft.direction}
        onChange={event => setDraft({ ...draft, direction: event.target.value as LogFilters["direction"] })}>
        <option value="">All directions</option>
        {Object.entries(directions).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
    </Field>
    <Field label="Rule set">
      <select className="ui-select" value={draft.ruleId} disabled={!rules.length && !draft.ruleId}
        onChange={event => setDraft({ ...draft, ruleId: event.target.value })}>
        <option value="">All rule sets</option>
        {draft.ruleId && !rules.some(rule => rule.id === draft.ruleId) && <option value={draft.ruleId}>Removed rule set</option>}
        {rules.map(rule => <option key={rule.id} value={rule.id}>{rule.name}</option>)}
      </select>
    </Field>
    <label className="ui-row logging-filter-outcome"><input type="checkbox" checked={draft.failed}
      onChange={event => setDraft({ ...draft, failed: event.target.checked })} />Unsuccessful only</label>
    <label className="ui-row logging-filter-outcome"><input type="checkbox" checked={draft.withBody}
      onChange={event => setDraft({ ...draft, withBody: event.target.checked })} />Has a captured body</label>
  </FilterDialog>;
}

function CaptureSettings({ initial, onClose, onSave }: { initial: Policy; onClose: () => void; onSave: (value: Policy) => void }) {
  const [value, setValue] = useState(initial);
  const [selectedId, setSelectedId] = useState(initial.rules[0]?.id ?? "");
  const selectedIndex = value.rules.findIndex(rule => rule.id === selectedId);
  const selected = value.rules[selectedIndex];

  function updateRule(rule: RuleSet) {
    setValue(previous => ({ ...previous, rules: previous.rules.map(item => item.id === rule.id ? rule : item) }));
  }

  function addRule() {
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
    const names = new Set(value.rules.map(rule => rule.name.trim().toLowerCase()));
    let index = value.rules.length + 1;
    while (names.has(`rule set ${index}`)) index++;
    const rule: RuleSet = { id, name: `Rule set ${index}`, enabled: true, target_prefix: "",
      categories: {}, directions: Object.keys(directions) as Direction[] };
    setValue(previous => ({ ...previous, rules: [rule, ...previous.rules] }));
    setSelectedId(id);
  }

  function moveRule(offset: number) {
    const rules = [...value.rules];
    const [rule] = rules.splice(selectedIndex, 1);
    rules.splice(selectedIndex + offset, 0, rule);
    setValue({ ...value, rules });
  }

  function removeRule() {
    const rules = value.rules.filter(rule => rule.id !== selectedId);
    setValue({ ...value, rules });
    setSelectedId(rules[Math.min(selectedIndex, rules.length - 1)]?.id ?? "");
  }

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function save(event: FormEvent) {
    event.preventDefault();
    const names = value.rules.map(rule => rule.name.trim().toLowerCase());
    if (names.includes("") || new Set(names).size !== names.length) {
      setError("Give each rule set a unique name.");
      return;
    }
    if (value.rules.some(rule => /[?#]/.test(rule.target_prefix))) {
      setError("Use target prefixes without query strings or fragments.");
      return;
    }
    setSaving(true);
    setError("");
    try { onSave(await api.put<Policy>(`${path}/settings`, value)); }
    catch (err) { setError(String(err)); }
    finally { setSaving(false); }
  }

  return <Modal title="Capture settings" onClose={onClose} width={700}>
    <form className="ui-stack" onSubmit={save}>
      <label className="ui-row"><input type="checkbox" checked={value.enabled}
        onChange={event => setValue({ ...value, enabled: event.target.checked })} />Enable logging</label>
      <div className="ui-row logging-toolbar">
        <label>Retention <select className="ui-select" value={value.retention_days}
          onChange={event => setValue({ ...value, retention_days: Number(event.target.value) })}>
          {[...new Set([1, 3, 7, 14, 30, initial.retention_days])].sort((a, b) => a - b).map(days => <option key={days} value={days}>{days} {days === 1 ? "day" : "days"}</option>)}
        </select></label>
        <label>Body limit <select className="ui-select" value={value.max_body_kb}
          onChange={event => setValue({ ...value, max_body_kb: Number(event.target.value) })}>
          {[4, 16, 64].map(limit => <option key={limit} value={limit}>{limit} KB</option>)}
        </select></label>
      </div>
      <section className="ui-stack" aria-labelledby="logging-rule-title">
        <div className="ui-row logging-header">
          <h3 id="logging-rule-title">Rule sets</h3>
          <Btn type="button" size="sm" variant="secondary" disabled={value.rules.length >= 50} onClick={addRule}><Plus />Add rule set</Btn>
        </div>
        <p className="ui-muted">The first enabled rule that matches the target, direction, and category decides what to capture.</p>
        {value.rules.length > 0 && <div className="ui-row logging-toolbar">
          <select className="ui-select" aria-label="Edit rule set" value={selectedId} onChange={event => setSelectedId(event.target.value)}>
            {value.rules.map((rule, index) => <option key={rule.id} value={rule.id}>
              {index + 1}. {rule.name || "Unnamed rule set"}{rule.enabled ? "" : " (disabled)"}
            </option>)}
          </select>
          <Btn type="button" size="sm" variant="secondary" aria-label="Move rule set up" title="Move up"
            disabled={selectedIndex <= 0} onClick={() => moveRule(-1)}><ArrowUp /></Btn>
          <Btn type="button" size="sm" variant="secondary" aria-label="Move rule set down" title="Move down"
            disabled={selectedIndex >= value.rules.length - 1} onClick={() => moveRule(1)}><ArrowDown /></Btn>
          <Btn type="button" size="sm" variant="ghost" onClick={removeRule}><Trash2 />Remove rule set</Btn>
        </div>}
        {selected && <div className="ui-stack">
          <div className="ui-row logging-toolbar">
            <label className="logging-field">Rule set name<input className="ui-input" required maxLength={80} value={selected.name}
              onChange={event => updateRule({ ...selected, name: event.target.value })} /></label>
            <label className="ui-row"><input type="checkbox" checked={selected.enabled}
              onChange={event => updateRule({ ...selected, enabled: event.target.checked })} />Enable this rule set</label>
          </div>
          <label className="logging-field">Target prefix<input className="ui-input" maxLength={500} value={selected.target_prefix} placeholder="All targets"
            onChange={event => updateRule({ ...selected, target_prefix: event.target.value })} /></label>
          <p className="ui-muted">Leave blank to match any target. To limit traffic, enter the beginning of a target shown in Logging, such as <code>/bookings/</code>.</p>
          <fieldset className="logging-directions"><legend>Directions to match</legend>
            <div className="ui-row logging-toolbar">{(Object.keys(directions) as Direction[]).map(direction =>
              <label className="ui-row" key={direction}><input type="checkbox" checked={selected.directions.includes(direction)}
                onChange={event => updateRule({ ...selected, directions: event.target.checked
                  ? [...selected.directions, direction] : selected.directions.filter(item => item !== direction) })} />{directions[direction]}</label>)}</div>
          </fieldset>
          <div className="ui-row logging-toolbar">
            <Btn type="button" size="sm" variant="secondary" onClick={() => {
              const captures = { ...selected.categories };
              for (const category of Object.keys(categories) as Category[]) {
                if (category !== "authentication" && category !== "system" && captures[category] !== "off") captures[category] = "full";
              }
              updateRule({ ...selected, categories: captures });
            }}>Capture both bodies</Btn>
          </div>
          <div className="logging-scroll"><table className="ui-table">
            <thead><tr><th>Category</th><th>Capture</th></tr></thead>
            <tbody>{(Object.keys(categories) as Category[]).map(category => <tr key={category}>
              <td>{categories[category]}</td>
              <td><select className="ui-select" aria-label={`${categories[category]} capture`} value={selected.categories[category] ?? ""}
                onChange={event => {
                  const updated = { ...selected.categories };
                  if (event.target.value) updated[category] = event.target.value as Mode;
                  else delete updated[category];
                  updateRule({ ...selected, categories: updated });
                }}>
                <option value="">Use next matching rule</option>
                {(Object.keys(modes) as Mode[]).filter(mode => (category !== "authentication" && category !== "system") || mode === "off" || mode === "metadata")
                  .map(mode => <option key={mode} value={mode}>{mode === "off" ? "Skip this traffic" : modes[mode]}</option>)}
              </select></td>
            </tr>)}</tbody>
          </table></div>
        </div>}
      </section>
      <p className="ui-muted">Bodies can contain personal data. Credential fields are masked. Authentication and dashboard traffic are metadata-only. Retention also caps the store at 100,000 entries.</p>
      {value.retention_days < initial.retention_days && <p className="ui-muted">Saving the shorter retention window immediately expires older logs.</p>}
      {error && <ErrorBanner message={error} />}
      <div className="ui-row logging-footer"><Btn type="button" variant="secondary" onClick={onClose}>Cancel</Btn>
        <Btn type="submit" disabled={saving}>{saving ? "Saving…" : "Save settings"}</Btn></div>
    </form>
  </Modal>;
}
