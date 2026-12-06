import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, eq, getTableColumns, gt, inArray, isNotNull, isNull, lte, or } from "drizzle-orm";
import {
  ai_agent_deployments, ai_agent_settings, ai_businesses, ai_deployment_grants,
  ai_knowledge_documents, ai_speech_providers,
} from "../schema.js";
import type { WidgetDesign } from "../../ai/widgetDesign.js";
import type { AgentIntake } from "../../ai/agentIntake.js";
import type { AgentBehaviour, LanguageSettings, LegacyVoice, VoiceSettings } from "../../ai/agentVoiceSettings.js";
import { chunkKnowledge, type KnowledgeChunk } from "../../knowledge/chunks.js";
import type { DrizzleDb } from "./types.js";

export type ToolBinding =
  | { endpoint_id: string; access: "public" | "session" }
  | { endpoint_id: string; access: "verified"; resource_arg: string };

export interface AgentSettings {
  business_id: string | null;
  shared_knowledge: boolean;
  all_business_knowledge?: boolean;
  additional_knowledge?: { business_id: string; include_authenticated: boolean }[];
  chat: boolean;
  voice: VoiceSettings | LegacyVoice | null;
  languages?: LanguageSettings;
  behaviour?: AgentBehaviour;
  intake?: AgentIntake;
  tools: ToolBinding[];
}

export interface DeploymentSettings {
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
  widget_expand?: boolean;  // the expand button that opens the widget as a centered window (on unless false)
  verifier_endpoint_id: string | null;
  challenge_endpoint_id: string | null;
  widget_design?: WidgetDesign | null;
  /** The last custom design, kept while the default widget is chosen, so choosing "Custom design" again brings it back. */
  saved_widget_design?: WidgetDesign | null;
}

export const DEFAULT_AGENT_SETTINGS: AgentSettings = {
  business_id: null, shared_knowledge: false, all_business_knowledge: false, additional_knowledge: [], chat: true, voice: null, tools: [],
};

const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
const parseDeployment = (row: typeof ai_agent_deployments.$inferSelect) => ({
  ...JSON.parse(row.settings) as DeploymentSettings, id: row.id, agent_id: row.agent_id,
});

const documentFields = getTableColumns(ai_knowledge_documents);

function indexedChunks(row: typeof ai_knowledge_documents.$inferSelect): KnowledgeChunk[] {
  return row.chunks ? JSON.parse(row.chunks) as KnowledgeChunk[] : chunkKnowledge(row.content);
}

export const agentRegistryRepo = {
  settings(db: Pick<DrizzleDb, "select">, agentId: string): AgentSettings {
    const row = db.select().from(ai_agent_settings).where(eq(ai_agent_settings.agent_id, agentId)).get();
    return row
      // Chat is always on for an agent; each deployment chooses its own channels (an older "Enable chat" switch is ignored).
      ? { ...DEFAULT_AGENT_SETTINGS, ...JSON.parse(row.settings), business_id: row.business_id, chat: true }
      : DEFAULT_AGENT_SETTINGS;
  },

  saveSettings(db: Pick<DrizzleDb, "transaction">, agentId: string, input: AgentSettings, revokeGrants = true) {
    const { business_id, ...settings } = input;
    const row = { agent_id: agentId, business_id, settings: JSON.stringify(settings) };
    db.transaction(tx => {
      tx.insert(ai_agent_settings).values(row).onConflictDoUpdate({
        target: ai_agent_settings.agent_id, set: { business_id, settings: row.settings },
      }).run();
      if (!revokeGrants) return;
      const deployments = tx.select({ id: ai_agent_deployments.id }).from(ai_agent_deployments)
        .where(eq(ai_agent_deployments.agent_id, agentId));
      tx.delete(ai_deployment_grants).where(
        and(eq(ai_deployment_grants.kind, "verification"), inArray(ai_deployment_grants.deployment_id, deployments))
      ).run();
    });
    return input;
  },

  businesses(db: DrizzleDb) {
    return db.select().from(ai_businesses).orderBy(ai_businesses.name).all();
  },

  createBusiness(db: DrizzleDb, name: string) {
    return db.insert(ai_businesses).values({ id: randomUUID(), name }).returning().get();
  },

  business(db: DrizzleDb, id: string) {
    return db.select().from(ai_businesses).where(eq(ai_businesses.id, id)).get();
  },

  documents(db: DrizzleDb, businessId: string | null, summary = false) {
    const { chunks: _chunks, content, ...summaryFields } = documentFields;
    return db.select(summary ? summaryFields : { ...summaryFields, content }).from(ai_knowledge_documents).where(
      businessId ? eq(ai_knowledge_documents.business_id, businessId) : isNull(ai_knowledge_documents.business_id)
    ).orderBy(ai_knowledge_documents.title).all();
  },

  document(db: DrizzleDb, id: string) {
    const row = db.select().from(ai_knowledge_documents).where(eq(ai_knowledge_documents.id, id)).get();
    return row && { ...row, chunks: indexedChunks(row) };
  },

  saveDocument(db: DrizzleDb, input: Omit<typeof ai_knowledge_documents.$inferInsert, "id" | "chunks" | "approved_for_agents" | "updated_at">, id?: string) {
    const chunks = chunkKnowledge(input.content);
    const values = { ...input, chunks: JSON.stringify(chunks), updated_at: new Date().toISOString() };
    const row = id ? db.update(ai_knowledge_documents).set(values).where(eq(ai_knowledge_documents.id, id)).returning().get()
      : db.insert(ai_knowledge_documents).values({ id: randomUUID(), ...values }).returning().get();
    return row && { ...row, chunks };
  },

  setDocumentApproval(db: DrizzleDb, id: string, approved: boolean) {
    return db.update(ai_knowledge_documents).set({ approved_for_agents: approved })
      .where(eq(ai_knowledge_documents.id, id))
      .returning({ approved_for_agents: ai_knowledge_documents.approved_for_agents }).get();
  },

  deleteDocument(db: DrizzleDb, id: string) {
    return db.delete(ai_knowledge_documents).where(eq(ai_knowledge_documents.id, id)).run().changes;
  },

  knowledge(db: DrizzleDb, settings: AgentSettings, signedIn: boolean) {
    const additional = settings.additional_knowledge ?? [];
    const selected = [...(settings.business_id ? [settings.business_id] : []), ...additional.map(item => item.business_id)];
    const businessColumn = ai_knowledge_documents.business_id;
    const businesses = settings.all_business_knowledge ? isNotNull(businessColumn)
      : selected.length ? inArray(businessColumn, selected) : undefined;
    const shared = settings.shared_knowledge ? isNull(businessColumn) : undefined;
    if (!businesses && !shared) return [];
    const permittedPrivate = [
      ...(settings.business_id ? [settings.business_id] : []),
      ...additional.filter(item => item.include_authenticated).map(item => item.business_id),
    ];
    const visibility = or(
      eq(ai_knowledge_documents.visibility, "public"),
      signedIn && permittedPrivate.length ? inArray(businessColumn, permittedPrivate) : undefined,
      signedIn ? shared : undefined,
    );
    return db.select().from(ai_knowledge_documents).where(and(
      eq(ai_knowledge_documents.approved_for_agents, true), or(businesses, shared), visibility,
    )).all()
      .map(row => ({ title: row.title, chunks: indexedChunks(row) }));
  },

  speechProviders(db: DrizzleDb) {
    return db.select().from(ai_speech_providers).orderBy(ai_speech_providers.name).all();
  },

  speechProvider(db: DrizzleDb, id: string) {
    return db.select().from(ai_speech_providers).where(eq(ai_speech_providers.id, id)).get();
  },

  setSpeechProviderStatus(db: DrizzleDb, id: string, active: boolean) {
    return db.update(ai_speech_providers).set({ is_active: active }).where(eq(ai_speech_providers.id, id)).returning().get();
  },

  saveSpeechProvider(db: DrizzleDb, input: Omit<typeof ai_speech_providers.$inferInsert, "id">, id?: string) {
    if (id) return db.update(ai_speech_providers).set(input).where(eq(ai_speech_providers.id, id)).returning().get();
    return db.insert(ai_speech_providers).values({ id: randomUUID(), ...input }).returning().get();
  },

  deployments(db: DrizzleDb, agentId: string) {
    return db.select().from(ai_agent_deployments)
      .where(eq(ai_agent_deployments.agent_id, agentId)).all().map(parseDeployment);
  },

  workflowEndpoints(db: DrizzleDb) {
    const ids = new Set<string>();
    for (const row of db.select().from(ai_agent_deployments).all()) {
      const deployment = parseDeployment(row);
      if (deployment.verifier_endpoint_id) ids.add(deployment.verifier_endpoint_id);
      if (deployment.challenge_endpoint_id) ids.add(deployment.challenge_endpoint_id);
    }
    for (const row of db.select({ settings: ai_agent_settings.settings }).from(ai_agent_settings).all()) {
      const source = (JSON.parse(row.settings) as AgentSettings).intake?.verification?.endpoint_id;
      if (source) ids.add(source);
    }
    return ids;
  },

  deployment(db: DrizzleDb, id: string) {
    const row = db.select().from(ai_agent_deployments).where(eq(ai_agent_deployments.id, id)).get();
    return row && parseDeployment(row);
  },

  saveDeployment(db: DrizzleDb, agentId: string, input: DeploymentSettings, id?: string) {
    if (id) return db.transaction(tx => {
      const filter = and(eq(ai_agent_deployments.agent_id, agentId), eq(ai_agent_deployments.id, id));
      const current = tx.select().from(ai_agent_deployments).where(filter).get();
      if (!current) return undefined;
      const { widget_design, saved_widget_design, widget_title, widget_subtitle, widget_launcher_text, widget_theme, widget_expand } = parseDeployment(current);
      const settings = JSON.stringify({ widget_title, widget_subtitle, widget_launcher_text, widget_theme, widget_expand, ...input,
        widget_design, saved_widget_design });
      const row = tx.update(ai_agent_deployments).set({ settings }).where(filter).returning().get()!;
      tx.delete(ai_deployment_grants).where(eq(ai_deployment_grants.deployment_id, id)).run();
      return parseDeployment(row);
    });
    return parseDeployment(db.insert(ai_agent_deployments)
      .values({ id: `ad_${randomBytes(18).toString("base64url")}`, agent_id: agentId, settings: JSON.stringify(input) }).returning().get());
  },

  /** `keep`: the custom design to keep while the default widget is chosen (the one being edited), else the last one. */
  saveWidgetDesign(db: DrizzleDb, agentId: string, id: string, widget_design: WidgetDesign | null, keep?: WidgetDesign | null) {
    return db.transaction(tx => {
      const filter = and(eq(ai_agent_deployments.agent_id, agentId), eq(ai_agent_deployments.id, id));
      const current = tx.select().from(ai_agent_deployments).where(filter).get();
      if (!current) return undefined;
      const previous = JSON.parse(current.settings) as DeploymentSettings;
      // Switching to the default widget keeps the custom design (saved_widget_design) for switching back.
      const saved_widget_design = widget_design ?? keep ?? previous.widget_design ?? previous.saved_widget_design ?? null;
      const settings = JSON.stringify({ ...previous, widget_design, saved_widget_design });
      return parseDeployment(tx.update(ai_agent_deployments).set({ settings }).where(filter).returning().get()!);
    });
  },

  deleteDeployment(db: DrizzleDb, agentId: string, id: string) {
    return db.delete(ai_agent_deployments)
      .where(and(eq(ai_agent_deployments.agent_id, agentId), eq(ai_agent_deployments.id, id))).run().changes;
  },

  mintGrant(db: DrizzleDb, deploymentId: string, origin: string, kind: "session" | "verification", subject: string) {
    const token = randomBytes(32).toString("base64url");
    const expiresAt = Date.now() + (kind === "session" ? 15 : 10) * 60_000;
    db.transaction(tx => {
      tx.delete(ai_deployment_grants).where(lte(ai_deployment_grants.expires_at, Date.now())).run();
      tx.insert(ai_deployment_grants).values({
        token_hash: tokenHash(token), deployment_id: deploymentId, origin, kind, subject, expires_at: expiresAt,
      }).run();
    });
    return { token, expires_at: expiresAt };
  },

  grant(db: DrizzleDb, deploymentId: string, origin: string, kind: "session" | "verification", token: string) {
    if (!/^[\w-]{43}$/.test(token)) return undefined;
    return db.select().from(ai_deployment_grants).where(and(
      eq(ai_deployment_grants.token_hash, tokenHash(token)),
      eq(ai_deployment_grants.deployment_id, deploymentId),
      eq(ai_deployment_grants.origin, origin),
      eq(ai_deployment_grants.kind, kind),
      gt(ai_deployment_grants.expires_at, Date.now()),
    )).get();
  },
};
