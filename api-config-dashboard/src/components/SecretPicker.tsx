import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Search } from "lucide-react";
import "./secretPicker.css";

/** What the picker needs from a secret; the full Secret type fits. */
export interface PickableSecret {
  _id: string;
  name: string;
  description?: string | null;
  source?: "aplomb" | "vault";
  vault_id?: string | null;
  vault_name?: string | null;
  vault_path?: string | null;
  vault_key?: string | null;
  status?: { loaded_at: string | null; error: string | null } | null;
}

interface Option { value: string; label: string; detail?: string; path?: boolean; warn?: string }
interface Group { label: string; options: Option[] }

/**
 * A searchable secret picker, grouped by where each secret is kept: in Aplomb,
 * or in each vault connection. Keyboard: arrows, Enter, Escape.
 *
 * `emptyLabel` adds a selectable "nothing" choice with the value "". Without it,
 * "" means not chosen yet and `placeholder` is shown. `extra` adds choices such
 * as "No authentication" after the secrets.
 */
export function SecretPicker({ secrets, value, onChange, placeholder = "Choose a secret", emptyLabel, extra = [], required, disabled, label = "Secret" }: {
  secrets: PickableSecret[];
  value: string | null | undefined;
  onChange: (value: string) => void;
  placeholder?: string;
  emptyLabel?: string;
  extra?: { value: string; label: string }[];
  required?: boolean;
  disabled?: boolean;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  /** Fixed position next to the trigger: below it, or above it when there is more room there. */
  const [place, setPlace] = useState<{ left: number; width: number; top?: number; bottom?: number; height: number } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const current = value ?? "";

  const groups = useMemo<Group[]>(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const matches = (...texts: Array<string | null | undefined>) => {
      const hay = texts.filter(Boolean).join(" ").toLowerCase();
      return words.every(word => hay.includes(word));
    };
    const sorted = [...secrets].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
    const own = sorted.filter(s => s.source !== "vault" && matches(s.name, s.description, "aplomb"));
    const byVault = new Map<string, { name: string; options: Option[] }>();
    for (const s of sorted.filter(s => s.source === "vault")) {
      const vault = s.vault_name ?? "Vault";
      const where = `${s.vault_path ?? ""}${s.vault_key ? ` → ${s.vault_key}` : ""}`;
      if (!matches(s.name, s.description, vault, where)) continue;
      const group = byVault.get(s.vault_id ?? vault) ?? { name: vault, options: [] };
      group.options.push({ value: s._id, label: s.name, detail: where, path: true, warn: s.status?.error ? "Can't read" : undefined });
      byVault.set(s.vault_id ?? vault, group);
    }
    const none = [
      ...(emptyLabel !== undefined ? [{ value: "", label: emptyLabel }] : []),
      ...extra,
    ].filter(o => matches(o.label));
    return [
      ...(none.length ? [{ label: "", options: none }] : []),
      ...(own.length ? [{ label: "Stored in Aplomb", options: own.map(s => ({ value: s._id, label: s.name, detail: s.description || undefined })) }] : []),
      ...[...byVault.values()].sort((a, b) => a.name.localeCompare(b.name)).map(g => ({ label: `From ${g.name}`, options: g.options })),
    ];
  }, [secrets, query, emptyLabel, extra]);
  const flat = groups.flatMap(g => g.options);

  const chosen = useMemo(() => {
    const secret = secrets.find(s => s._id === current);
    if (secret) return { label: secret.name, tag: secret.source === "vault" ? secret.vault_name ?? "Vault" : "Aplomb" };
    const special = extra.find(o => o.value === current) ?? (current === "" && emptyLabel !== undefined ? { label: emptyLabel } : null);
    if (special) return { label: special.label, tag: "" };
    if (current) return { label: "Secret not found", tag: "" };
    return null;
  }, [secrets, current, extra, emptyLabel]);

  const measure = () => {
    const box = trigger.current?.getBoundingClientRect();
    if (!box) return;
    const gap = 6, edge = 12;
    const below = window.innerHeight - box.bottom - gap - edge;
    const above = box.top - gap - edge;
    const up = below < 260 && above > below;
    const width = Math.min(Math.max(box.width, 300), window.innerWidth - edge * 2);
    const left = Math.max(edge, Math.min(box.left, window.innerWidth - width - edge));
    const height = Math.max(160, Math.min(380, up ? above : below));
    setPlace(up ? { left, width, height, bottom: window.innerHeight - box.top + gap } : { left, width, height, top: box.bottom + gap });
  };
  useLayoutEffect(() => { if (open) measure(); }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !trigger.current?.contains(target)) setOpen(false);
    };
    const move = () => measure();
    document.addEventListener("mousedown", away);
    window.addEventListener("resize", move);
    window.addEventListener("scroll", move, true);
    return () => { document.removeEventListener("mousedown", away); window.removeEventListener("resize", move); window.removeEventListener("scroll", move, true); };
  }, [open]);
  useEffect(() => { list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" }); }, [active, open]);

  function show() {
    if (disabled) return;
    trigger.current?.scrollIntoView({ block: "nearest" });
    setQuery("");
    setActive(Math.max(0, flat.findIndex(o => o.value === current)));
    setOpen(true);
  }
  function pick(next: string) {
    onChange(next);
    setOpen(false);
    trigger.current?.focus();
  }
  function keys(event: React.KeyboardEvent) {
    if (event.key === "ArrowDown") { event.preventDefault(); setActive(i => Math.min(flat.length - 1, i + 1)); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setActive(i => Math.max(0, i - 1)); }
    else if (event.key === "Enter") { event.preventDefault(); if (flat[active]) pick(flat[active].value); }
    else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus(); }
  }

  let index = -1;
  return <div className="app-secretpick">
    <button ref={trigger} type="button" className="ui-select app-secretpick__trigger" disabled={disabled} aria-haspopup="listbox" aria-expanded={open} aria-label={label}
      onClick={() => open ? setOpen(false) : show()}
      onKeyDown={event => { if (!open && (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ")) { event.preventDefault(); show(); } }}>
      {chosen ? <span className="app-secretpick__value">{chosen.label}</span> : <span className="app-secretpick__placeholder">{placeholder}</span>}
      {chosen?.tag && <span className="app-secretpick__tag">{chosen.tag}</span>}
      <ChevronDown size={15} className="app-secretpick__chevron" />
    </button>
    {/* Lets the browser's own "please choose" message work for a required picker. */}
    {required && <input className="app-secretpick__required" tabIndex={-1} aria-hidden required value={current && current !== "" ? current : chosen && emptyLabel !== undefined ? "-" : ""} onChange={() => undefined}
      onFocus={() => trigger.current?.focus()} />}
    {open && place && createPortal(
      <div ref={panel} className={`app-secretpick__panel ${place.bottom !== undefined ? "is-up" : ""}`} style={{ left: place.left, top: place.top, bottom: place.bottom, width: place.width, maxHeight: place.height }} onKeyDown={keys}>
        <div className="app-secretpick__search">
          <Search size={14} />
          <input autoFocus value={query} placeholder={`Search ${secrets.length} secret${secrets.length === 1 ? "" : "s"}`} aria-label="Search secrets"
            onChange={event => { setQuery(event.target.value); setActive(0); }} />
        </div>
        <div ref={list} className="app-secretpick__list" role="listbox" aria-label={label}>
          {!flat.length && <div className="app-secretpick__empty">{secrets.length ? "No secret matches." : "No secrets yet. Add one under Tenant Settings → Secrets."}</div>}
          {groups.map(group => <div key={group.label || "none"} role="group" aria-label={group.label || undefined}>
            {group.label && <div className="app-secretpick__group">{group.label}<span>{group.options.length}</span></div>}
            {group.options.map(option => {
              index += 1;
              const mine = index;
              return <div key={option.value || "empty"} data-index={mine} role="option" aria-selected={option.value === current}
                className={`app-secretpick__option ${mine === active ? "is-active" : ""}`}
                onMouseEnter={() => setActive(mine)} onMouseDown={event => event.preventDefault()} onClick={() => pick(option.value)}>
                <span className="app-secretpick__check">{option.value === current && <Check size={14} />}</span>
                <span className="app-secretpick__text">
                  <span className="app-secretpick__name">{option.label}</span>
                  {option.detail && <span className={`app-secretpick__detail ${option.path ? "is-path" : ""}`}>{option.detail}</span>}
                </span>
                {option.warn && <span className="app-secretpick__warn">{option.warn}</span>}
              </div>;
            })}
          </div>)}
        </div>
      </div>, document.body)}
  </div>;
}
