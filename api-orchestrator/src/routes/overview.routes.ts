import { count, eq, sql } from "drizzle-orm";
import { Router } from "express";
import { voiceRoutes } from "../ai/relayVoice.js";
import { can, requirePermission } from "../auth/rbac.js";
import { config } from "../config/appConfig.js";
import { getDb } from "../db/client.js";
import { activityRepo } from "../db/repos/activityRepo.js";
import { agentRegistryRepo } from "../db/repos/agentRegistryRepo.js";
import { ai_agent_deployments, ai_bots, apps } from "../db/schema.js";
import { allowsAgents, allowsFeature, licenseStatus } from "../licensing/entitlements.js";

type Alert = {
  level: "warning" | "error";
  title: string;
  description: string;
  href: string;
  action: string;
};

function licenseAlert(status: ReturnType<typeof licenseStatus>, activeDeployments: number): Alert | undefined {
  const base = { href: "/settings/license", action: "Open License & usage" };
  if (status.status === "expired" || status.status === "invalid") {
    return {
      ...base,
      level: "error",
      title: status.status === "expired" ? "License expired" : "License could not be verified",
      description: "Import a valid license to publish deployment changes.",
    };
  }
  if (status.status === "unlicensed" && activeDeployments > 0) {
    return { ...base, level: "warning", title: "Agent license required", description: "Import a license to enable the configured agent deployments." };
  }
  if (status.status === "grace") {
    return { ...base, level: "warning", title: "License grace period", description: "Renew the license to keep publishing deployment changes." };
  }
  if (status.status === "active" && status.expires_at) {
    const days = Math.ceil((Date.parse(status.expires_at) - Date.now()) / 86_400_000);
    if (days <= 14) {
      return {
        ...base, level: "warning", title: "License expires soon",
        description: days <= 1 ? "The current license expires within 24 hours." : `The current license expires in ${days} days.`,
      };
    }
  }
}

const router = Router();
router.use(requirePermission("view:any"));
router.get("/", (req, res) => {
  const db = getDb();
  const user = req.dashboardUser!;
  const activeApps = db.select({ count: count() }).from(apps).where(eq(apps.status, "active")).get()?.count ?? 0;
  const snapshot: { active_apps: number; active_agents?: number; active_deployments?: number } = { active_apps: activeApps };
  const alerts: Alert[] = [];
  const canViewActivity = can(user, "view:activity");
  const canManageAgents = can(user, "manage:providers");

  if (canManageAgents) {
    const agents = db.select({ id: ai_bots.id, name: ai_bots.name }).from(ai_bots).where(eq(ai_bots.is_active, true)).all();
    const deployments = db.select({
      agentId: ai_agent_deployments.agent_id,
      voice: sql<number>`json_extract(${ai_agent_deployments.settings}, '$.voice')`,
    }).from(ai_agent_deployments)
      .innerJoin(ai_bots, eq(ai_bots.id, ai_agent_deployments.agent_id))
      .where(sql`${ai_bots.is_active} = 1 AND json_extract(${ai_agent_deployments.settings}, '$.active') = 1`).all();
    snapshot.active_agents = agents.length;
    snapshot.active_deployments = deployments.length;
    if (can(user, "manage:users")) {
      const alert = licenseAlert(licenseStatus(), deployments.length);
      if (alert) alerts.push(alert);
    }

    if (config.ai.enabled && allowsFeature("browser_voice")) {
      const voiceAgentIds = new Set(deployments.filter(row => row.voice === 1).map(row => row.agentId));
      for (const agent of agents) {
        if (!voiceAgentIds.has(agent.id) || voiceRoutes(agentRegistryRepo.settings(db, agent.id)).options.length) continue;
        alerts.push({
          level: "warning", title: `${agent.name} needs voice setup`,
          description: "An active deployment uses voice. Configure a language with active STT and TTS providers and a voice.",
          href: `/bots/${encodeURIComponent(agent.id)}?tab=voice`, action: "Configure voice",
        });
      }
    }
  }

  if (canViewActivity) {
    for (const app of activityRepo.repeatedUpstreamFailures(db)) {
      alerts.push({
        level: "error", title: `${app.name} has repeated upstream failures`,
        description: `${app.failures} upstream failures in the last 24 hours.`,
        href: `/activity?kind=api&q=${encodeURIComponent(app.name)}`, action: "Review requests",
      });
    }
  }

  res.set("Cache-Control", "no-store").json({
    snapshot,
    activity: canViewActivity ? activityRepo.workspaceTraffic(db) : null,
    attention: canManageAgents || canViewActivity ? alerts : null,
    can_create_agent: canManageAgents && allowsAgents("publish"),
  });
});

export default router;
