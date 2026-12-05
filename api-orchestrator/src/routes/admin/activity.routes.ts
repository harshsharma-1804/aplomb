import { Router, type Request } from "express";
import { requirePermission } from "../../auth/rbac.js";
import { getDb } from "../../db/client.js";
import { activityRepo, type ActivityFilter } from "../../db/repos/activityRepo.js";

const router = Router();
router.use(requirePermission("view:activity"));
router.use((_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); });

function parseTimestamp(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return NaN;
  const timestamp = Date.parse(value);
  const canonical = value.length === 20 ? value.replace("Z", ".000Z") : value;
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === canonical ? timestamp : NaN;
}

function readFilter(req: Request): ActivityFilter | undefined {
  const { kind, channel, order, agent, source, outcome, from, to } = req.query;
  const query = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : undefined;
  const hours = req.query.hours === undefined ? undefined : Number(req.query.hours);
  if ((kind !== undefined && kind !== "api" && kind !== "agent" && kind !== "tool")
    || (channel !== undefined && channel !== "chat" && channel !== "voice")
    || (order !== undefined && order !== "slowest" && order !== "recent" && order !== "agent")
    || (agent !== undefined && (typeof agent !== "string" || !/^[\w-]{1,100}$/.test(agent)))
    || (source !== undefined && (typeof source !== "string" || !/^[a-z][a-z0-9_-]{0,39}$/.test(source)))
    || (outcome !== undefined && outcome !== "successful" && outcome !== "unsuccessful" && outcome !== "blocked")
    || (hours !== undefined && ![1, 24, 168, 720].includes(hours))) return undefined;
  const custom = from !== undefined || to !== undefined;
  const start = parseTimestamp(from);
  const end = parseTimestamp(to);
  if (custom && (hours !== undefined || !Number.isFinite(start) || !Number.isFinite(end) || start >= end)) return;
  return { kind, channel, order, query, hours, agentId: agent, source, outcome, range: custom ? { from: start, to: end } : undefined };
}

router.get("/agents", (_req, res) => { res.json(activityRepo.agents(getDb())); });

router.get("/summary", (req, res) => {
  const filter = readFilter(req);
  if (!filter) return void res.status(400).json({ error: "Invalid activity filter." });
  res.json(activityRepo.summary(getDb(), { ...filter, hours: filter.hours ?? 24 }));
});

router.get("/trend", (req, res) => {
  const filter = readFilter(req);
  if (!filter) return void res.status(400).json({ error: "Invalid activity filter." });
  res.json(activityRepo.trend(getDb(), { ...filter, hours: filter.hours ?? 24 }));
});

router.get("/", (req, res) => {
  const filter = readFilter(req);
  const page = Number(req.query.page ?? 1);
  if (!filter || !Number.isSafeInteger(page) || page < 1) {
    return void res.status(400).json({ error: "Invalid activity filter." });
  }
  res.json(activityRepo.recent(getDb(), { ...filter, limit: 50, offset: (page - 1) * 50 }));
});

router.get("/:id", (req, res) => {
  const event = activityRepo.detail(getDb(), req.params.id);
  if (!event) return void res.status(404).json({ error: "Activity event unavailable." });
  res.json(event);
});

export default router;
