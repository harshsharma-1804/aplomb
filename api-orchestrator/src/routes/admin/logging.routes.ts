import { Router } from "express";
import { requirePermission } from "../../auth/rbac.js";
import { CATEGORIES, DIRECTIONS, isRuleId, loggingStore, parsePolicy } from "../../logging/store.js";

const router = Router();
router.use(requirePermission("manage:logging"));
router.use((_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); });

router.get("/settings", (_req, res) => { res.json(loggingStore.policy()); });
router.put("/settings", (req, res) => {
  const policy = parsePolicy(req.body);
  if (!policy) return void res.status(400).json({ error: "Invalid logging settings." });
  loggingStore.save(policy);
  loggingStore.purge();
  res.json(policy);
});

router.get("/", (req, res) => {
  const { category, direction, request_id, rule_id, q, failed, with_body } = req.query;
  const page = Number(req.query.page ?? 1);
  const matchedCategory = CATEGORIES.find(value => value === category);
  const matchedDirection = DIRECTIONS.find(value => value === direction);
  if (!Number.isSafeInteger(page) || page < 1 || page > 2000
    || (category !== undefined && !matchedCategory) || (direction !== undefined && !matchedDirection)
    || (request_id !== undefined && (typeof request_id !== "string" || !/^[a-f\d-]{36}$/i.test(request_id)))
    || (rule_id !== undefined && !isRuleId(rule_id))
    || (q !== undefined && (typeof q !== "string" || q.length > 120))
    || (failed !== undefined && failed !== "true") || (with_body !== undefined && with_body !== "true")) {
    return void res.status(400).json({ error: "Invalid log filter." });
  }
  res.json(loggingStore.list({ category: matchedCategory, direction: matchedDirection,
    requestId: request_id, ruleId: rule_id, query: q, failed: failed === "true", withBody: with_body === "true", page }));
});

router.get("/:id", (req, res) => {
  const log = loggingStore.detail(req.params.id);
  if (!log) return void res.status(404).json({ error: "Log unavailable." });
  res.json(log);
});

export default router;
