import type { Response } from "express";
import { ActivityTrace } from "../activity/timing.js";
import { getDb } from "../db/client.js";
import { recordActivity } from "../db/repos/activityRepo.js";
import { runChatAgent } from "./chatAgent.js";

type TurnContext = {
  channel: "chat" | "voice";
  source: "browser" | "client" | "relay";
  deploymentId?: string;
  appId?: string;
  appName?: string;
  voiceSessionId?: string;
  trace?: ActivityTrace;
};

export async function runObservedAgentTurn(
  history: Parameters<typeof runChatAgent>[0],
  userId: string,
  options: Parameters<typeof runChatAgent>[2],
  context: TurnContext,
) {
  const trace = context.trace ?? new ActivityTrace();
  trace.recorded = true;
  const entry = {
    kind: "agent" as const, source: context.source, target: context.channel,
    agent_id: options.id, agent_name: options.name, deployment_id: context.deploymentId,
    app_id: context.appId, app_name: context.appName, voice_session_id: context.voiceSessionId,
    question: [...history].reverse().find(message => message.from === "user")?.message,
  };
  try {
    const result = await runChatAgent(history, userId, { ...options, turnId: trace.id, trace });
    const elapsed = trace.elapsed();
    recordActivity(getDb(), { ...entry, outcome: result.meta.classified ?? "ok",
      answer: result.messages.at(-1)?.message, duration_ms: elapsed,
      response_ms: context.channel === "chat" ? elapsed : null }, trace);
    return result;
  } catch (error) {
    const outcome = options.signal?.aborted ? "interrupted" : "error";  // replaced by the caller's next turn
    recordActivity(getDb(), { ...entry, outcome, duration_ms: trace.elapsed() }, trace);
    throw error;
  }
}

export function observeRejectedTurn(
  res: Response, trace: ActivityTrace, context: TurnContext & { agentId?: string; agentName?: string },
) {
  res.once("finish", () => {
    if (trace.recorded || res.statusCode < 400) return;
    recordActivity(getDb(), {
      kind: "agent", source: context.source, target: context.channel, outcome: "error",
      status: res.statusCode, duration_ms: trace.elapsed(), deployment_id: context.deploymentId,
      voice_session_id: context.voiceSessionId, agent_id: context.agentId, agent_name: context.agentName,
    }, trace);
  });
}
