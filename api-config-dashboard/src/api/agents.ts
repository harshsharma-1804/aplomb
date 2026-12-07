export const AGENT_ADMIN = "/__config/admin/agents";

export interface Business { id: string; name: string }

export interface KnowledgeDocument {
  id: string;
  business_id: string | null;
  title: string;
  source_name: string | null;
  visibility: "public" | "authenticated";
  approved_for_agents: boolean;
  updated_at: string | null;
}

export interface KnowledgeDocumentDetail extends KnowledgeDocument {
  content: string;
  chunks: { heading: string | null; text: string }[];
}

export interface SpeechProvider {
  id: string;
  name: string;
  kind: "stt" | "tts";
  is_active: boolean;
  driver: string;
  base_url: string;
  model: string;
  secret_id: string | null;
}

export interface AgentTool {
  id: string;
  app_id: string;
  app_path: string;
  name: string;
  description: string;
  method: string;
  arguments: string[];
  identity_args: string[];
}

export interface ToolBinding {
  endpoint_id: string;
  access: "public" | "session" | "verified";
  resource_arg?: string;
}

export interface LanguageSettings { options: string[]; default: string }

export interface AgentBehaviour {
  style: string;
  instructions: string;
  greeting: Record<string, string>;
  ai_disclosure: Record<string, string>;
  recording_disclosure: Record<string, string>;
  ending?: ConversationEnding;
}

/** Ending the conversation when the user says goodbye (chat and voice). */
export interface ConversationEnding {
  chat: boolean;
  voice: boolean;
  common: boolean;
  phrases: string[];
  goodbye: Record<string, string>;
}
export const DEFAULT_ENDING: ConversationEnding = { chat: true, voice: true, common: true, phrases: [], goodbye: {} };

export interface VoiceProfile {
  stt: { provider_id: string; model: string; locale: string; keywords: string[] };
  tts: { provider_id: string; model: string; voice: string; rate: number };
}

export interface VoiceListening {
  sensitivity: "low" | "normal" | "high";
  interruptionMinWords: number;
  pushToTalk: "off" | "optional" | "required";
  pauseMs?: number;
  vad: { minVolume?: number; confidence?: number; startSecs?: number };
}

export interface VoiceSettings {
  profiles: Record<string, VoiceProfile>;
  default_language: string | null;
  listening: VoiceListening;
  waiting: {
    enabled: boolean;
    firstAfterMs: number;
    stillAfterMs: number;
    apologyEveryMs: number;
    style?: "adaptive" | "fixed";
    phrases: Record<"first" | "still" | "apology", Record<string, string>>;
  };
  idle: { enabled: boolean; afterMs: number; checkIns: number; endCall: boolean };
  pronunciations: { word: string; sayAs: string }[];
  /** Phone calls: a language listed here has its own providers and voice; otherwise the browser settings apply. */
  phone?: { profiles: Record<string, VoiceProfile>; listening?: VoiceListening };
}

interface LegacyVoice { stt_id: string; tts_id: string; voice: string; language?: string }

export interface IntakeQuestion {
  id: string;
  label?: string;
  kind: "text" | "reference" | "phone" | "code" | "email" | "number" | "boolean" | "date";
  prompt: Record<string, string>;
}

export interface IntakeVerification {
  endpoint_id: string;
  inputs: { argument: string; question_id: string }[];
  verified_field: string;
  resource_field: string | null;
}

export interface IntakeVerificationSource {
  id: string;
  name: string;
  inputs: { name: string; type: "string" | "number" | "boolean"; required: boolean }[];
  outputs: { path: string; type: "string" | "number" | "boolean" }[];
}

export interface AgentIntake {
  enabled: boolean;
  intro: Record<string, string>;
  handoff: Record<string, string>;
  retry?: Record<string, string>;
  failure?: Record<string, string>;
  questions: IntakeQuestion[];
  verify_record: boolean;
  max_attempts: number;
  verification?: IntakeVerification;
}

export interface AgentSettings {
  business_id: string | null;
  shared_knowledge: boolean;
  all_business_knowledge: boolean;
  additional_knowledge: { business_id: string; include_authenticated: boolean }[];
  chat: boolean;
  voice: VoiceSettings | LegacyVoice | null;
  languages?: LanguageSettings;
  behaviour?: AgentBehaviour;
  intake?: AgentIntake;
  tools: ToolBinding[];
}

export interface WidgetDesign { html: string; css: string }

export interface AgentDeployment {
  id: string;
  name: string;
  active: boolean;
  origins: string[];
  access: "public" | "session";
  auth_app_id: string | null;
  login_url: string | null;
  chat: boolean;
  voice: boolean;
  welcome: string;
  color: string;
  placement: "left" | "right";
  widget_title?: string;
  widget_subtitle?: string;
  widget_launcher_text?: string;
  widget_theme?: "dark" | "light" | "auto";
  widget_expand?: boolean;
  verifier_endpoint_id: string | null;
  challenge_endpoint_id: string | null;
  widget_design?: WidgetDesign | null;
  saved_widget_design?: WidgetDesign | null;  // the last custom design while the default widget is chosen
}
