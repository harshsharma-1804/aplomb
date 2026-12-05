import type { ActivityTrace } from "../activity/timing.js";
import { agentRegistryRepo, type AgentSettings } from "../db/repos/agentRegistryRepo.js";
import type { DrizzleDb } from "../db/repos/types.js";

const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];

export function retrieveAgentKnowledge(db: DrizzleDb, settings: AgentSettings, query: string, signedIn: boolean, trace?: ActivityTrace) {
  const terms = new Set(words(query));
  if (!settings.business_id && !settings.shared_knowledge && !settings.all_business_knowledge && !settings.additional_knowledge?.length) {
    trace?.skip("knowledge_search", "No knowledge collection");
    return [];
  }
  if (!terms.size) {
    trace?.skip("knowledge_search", "No searchable terms");
    return [];
  }
  const search = () => agentRegistryRepo.knowledge(db, settings, signedIn);
  const documents = trace ? trace.measure("knowledge_search", search) : search();
  const endScoring = trace?.start("knowledge_scoring", `${documents.length} documents`);
  const matches: { title: string; text: string; score: number }[] = [];
  for (const document of documents) {
    const titleWords = new Set(words(document.title));
    for (const { heading, text } of document.chunks) {
      const excerptWords = new Set(words(heading ? `${heading} ${text}` : text));
      let score = 0;
      for (const term of terms) {
        if (excerptWords.has(term)) score += 1;
        if (titleWords.has(term)) score += 2;
      }
      if (score) matches.push({ title: document.title, text, score });
    }
  }
  const result = matches.sort((a, b) => b.score - a.score).slice(0, 4).map(({ title, text }) => ({ title, text }));
  endScoring?.();
  return result;
}
