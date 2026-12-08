import { Building2, Globe, Link, KeyRound, Mail, Lock, Bot, Users, Palette, Monitor, Moon, Sun, FileCheck, ArrowRight, Mic, Volume2, Vault, type LucideIcon } from "lucide-react";
import { DetailBackLink } from "../../components/DetailBackLink";
import { useTheme } from "../../theme/ThemeContext";
import { Card, SectionHead, Btn } from "../../components";

import { Navigate, useNavigate, useParams } from "react-router-dom";
import { useSession } from "../../auth/SessionContext";
import { C } from "../../components";
import { useBreadcrumb } from "../../components/BreadcrumbContext";
import { OrganizationTab } from "./tabs/OrganizationTab";
import { HostAllowlistTab } from "./tabs/HostAllowlistTab";
import { IdentityProvidersTab } from "./tabs/IdentityProvidersTab";
import { SecretsTab } from "./tabs/SecretsTab";
import { VaultsTab } from "./tabs/VaultsTab";
import { UsersTab } from "./tabs/UsersTab";
import { AllowedOriginsTab } from "./tabs/AllowedOriginsTab";
import { LicenseTab } from "./tabs/LicenseTab";
import { LlmProvidersTab } from "./tabs/LlmProvidersTab";
import { SpeechProvidersTab } from "./tabs/SpeechProvidersTab";
import { MailTab } from "./tabs/MailTab";

const TABS = [
  { key: "appearance", label: "Appearance", icon: Palette, adminOnly: false },
  { key: "organization",       label: "Organization",        icon: Building2, adminOnly: false },
  { key: "host-allowlist",     label: "Host Allowlist",      icon: Globe, adminOnly: true  },
  { key: "allowed-origins",    label: "Allowed Origins",     icon: Link, adminOnly: true  },
  { key: "identity-providers", label: "Identity Providers",  icon: KeyRound, adminOnly: true  },
  { key: "mail",               label: "Mail (SMTP)",         icon: Mail, adminOnly: true  },
  { key: "secrets",            label: "Secrets",             icon: Lock, adminOnly: true  },
  { key: "vaults",             label: "Vaults",              icon: Vault, adminOnly: true  },
  { key: "ai",                 label: "AI Providers",            icon: Bot, adminOnly: true  },
  { key: "license", label: "License & usage", icon: FileCheck, adminOnly: true },
  { key: "users",              label: "Users",               icon: Users, adminOnly: true  },
];

const DESCRIPTIONS: Record<string,string> = {
  appearance:"Color palettes, light mode, dark mode, and your browser preferences.",
  organization:"Workspace name, slug, and organization identity.",
  "host-allowlist":"Trusted upstream hosts your endpoints can connect to.",
  "allowed-origins":"Web origins allowed to call the runtime API.",
  "identity-providers":"OIDC issuers and client credentials for sign-in.",
  mail:"SMTP senders, delivery routing, and phone verification.",
  secrets:"Encrypted credentials referenced by upstream services.",
  vaults:"Outside secret stores, such as HashiCorp Vault or AWS Secrets Manager, that secrets can be read from.",
  ai:"Manage the language models and speech services available to agents.",
  license:"Import a self-hosted license and view monthly usage.",
  users:"Manage dashboard administrators and their access.",
};

const AI_SECTIONS = [
  { key: "llm", label: "LLM Providers", icon: Bot, description: "Configure OpenAI-compatible models and their credentials." },
  { key: "stt", label: "Speech to Text Providers", icon: Mic, description: "Configure transcription services such as Deepgram or Whisper." },
  { key: "tts", label: "Text to Speech Providers", icon: Volume2, description: "Configure voice services such as ElevenLabs or Kokoro." },
] as const;

function SettingsTile({ label, description, icon: Icon, onClick }: {
  label: string; description: string; icon: LucideIcon; onClick: () => void;
}) {
  return <button type="button" className="ui-navcard" onClick={onClick}>
    <span className="ui-tile"><Icon /></span><ArrowRight className="ui-navcard__arrow" size={16} />
    <span><span className="ui-navcard__title">{label}</span><span className="ui-navcard__desc">{description}</span></span>
  </button>;
}

export function SettingsPage() {
  const { can } = useSession();
  const { tab, provider } = useParams<{ tab?: string; provider?: string }>();
  const navigate = useNavigate();
  const visibleSection = TABS.find(t => t.key === tab && (!t.adminOnly || can("manage:users")));
  const activeTab = visibleSection?.key;
  const aiSection = activeTab === "ai" ? AI_SECTIONS.find(section => section.key === provider) : undefined;
  useBreadcrumb(`/settings${activeTab ? `/${activeTab}` : ""}${aiSection ? `/${aiSection.key}` : ""}`, [
    { label: "Tenant Settings", to: "/settings" },
    ...(visibleSection ? [{ label: visibleSection.label, to: aiSection ? "/settings/ai" : undefined }] : []),
    ...(aiSection ? [{ label: aiSection.label }] : []),
  ]);

  if (tab === "speech") return <Navigate to="/settings/ai" replace />;
  if (provider && !aiSection) return <Navigate to={activeTab ? `/settings/${activeTab}` : "/settings"} replace />;

  const visibleTabs = TABS.filter(t => !t.adminOnly || can("manage:users"));

  return (
    <div className="app-page" style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
      <div className="ui-pagehead">
        <div className="ui-detail-heading">
          {visibleSection && <DetailBackLink to={aiSection ? "/settings/ai" : "/settings"} label={aiSection ? "Back to AI Providers" : "Back to tenant settings"} />}
          <div><h1>{aiSection?.label ?? visibleSection?.label ?? "Tenant Settings"}</h1><p className="ui-muted">{aiSection?.description ?? (activeTab ? DESCRIPTIONS[activeTab] : "Manage your organization, allowed upstream hosts, identity providers, secrets, and users.")}</p></div>
        </div>
      </div>
      <div className="ui-page__body">{!activeTab ? <div className="ui-cardgrid app-settings-hub">{visibleTabs.map(tab => <SettingsTile key={tab.key} label={tab.label} description={DESCRIPTIONS[tab.key]}
        icon={tab.icon} onClick={() => navigate(`/settings/${tab.key}`)} />)}</div> :
      <div className="app-settings-detail">
        <div>
          {activeTab === "appearance" && <AppearanceTab />}
          {activeTab === "organization"       && <OrganizationTab />}
          {activeTab === "host-allowlist"     && <HostAllowlistTab />}
          {activeTab === "allowed-origins"    && <AllowedOriginsTab />}
          {activeTab === "identity-providers" && <IdentityProvidersTab />}
          {activeTab === "mail"               && <MailTab />}
          {activeTab === "secrets"            && <SecretsTab />}
          {activeTab === "vaults"             && <VaultsTab />}
          {activeTab === "ai" && !aiSection && <div className="ui-cardgrid app-settings-hub">
            {AI_SECTIONS.map(section => <SettingsTile key={section.key} label={section.label} description={section.description} icon={section.icon}
              onClick={() => navigate(`/settings/ai/${section.key}`)} />)}
          </div>}
          {aiSection?.key === "llm" && <LlmProvidersTab />}
          {aiSection && (aiSection.key === "stt" || aiSection.key === "tts") && <SpeechProvidersTab key={aiSection.key} kind={aiSection.key} />}
          {activeTab === "license" && <LicenseTab />}
          {activeTab === "users"              && <UsersTab />}
        </div>
      </div>}</div>
    </div>
  );
}

const PALETTES = [
  {value:"current",name:"Midnight Console",description:"The current cyan and blue palette.",colors:["#f4f6fa","#ffffff","#0a0d14","#0891b2","#0284c7"],weights:[40,25,15,10,10]},
  {value:"coastal",name:"Coastal Linen",description:"Our original blue, white and warm beige design.",colors:["#f5f2eb","#ffffff","#17324d","#245fd3","#eaf1ff"],weights:[40,25,15,10,10]},
  {value:"monochrome",name:"Graphite",description:"White, charcoal and balanced gray shades.",colors:["#fafafa","#ffffff","#171717","#404040","#737373"],weights:[40,25,15,10,10]},
  {value:"orchid",name:"Orchid",description:"Soft orchid whites with deep plum accents.",colors:["#fcf5ff","#24102b","#3c2842","#2c272e","#6f6473","#efdcf5"],weights:[60,10,10,5,5,10]},
] as const;
function AppearanceTab() {
  const { choice, setChoice, palette, setPalette } = useTheme();
  return <div className="ui-stack"><Card><SectionHead title="Color palette"/><div className="app-appearance"><p className="ui-muted">Choose a palette. Your color and display preferences are saved on this browser.</p><div className="app-palette-grid">{PALETTES.map(item=><button key={item.value} type="button" className={`app-palette-tile ${palette===item.value ? "is-selected" : ""}`} aria-pressed={palette===item.value} aria-label={`${item.name} palette`} onClick={()=>setPalette(item.value)}>
    <span className="app-palette-preview" aria-hidden="true" style={{background:item.colors[0]}}><span className="app-palette-rail" style={{background:item.colors[2]}}/><span className="app-palette-preview-body"><span className="app-palette-preview-line" style={{background:item.colors[3]}}/><span className="app-palette-preview-card" style={{background:item.value==="orchid" ? item.colors[0] : item.colors[1]}}/><span className="app-palette-preview-action" style={{background:item.value==="orchid" ? item.colors[2] : item.colors[3]}}/></span></span>
    <span className="app-palette-title"><strong>{item.name}</strong>{item.value==="current" && <span className="ui-badge">Default</span>}{palette===item.value && <span className="app-palette-check" aria-label="Selected">✓</span>}</span><span className="ui-muted app-palette-description">{item.description}</span>
  </button>)}</div></div></Card><Card><SectionHead title="Display mode"/><div className="app-appearance"><div className="app-appearance-options">{([{value:"light",label:"Light",icon:Sun},{value:"dark",label:"Dark",icon:Moon},{value:"system",label:"System",icon:Monitor}] as const).map(item=><Btn key={item.value} variant={choice===item.value ? "primary" : "secondary"} aria-pressed={choice===item.value} onClick={()=>setChoice(item.value)}><item.icon/>{item.label}</Btn>)}</div></div></Card></div>;
}
