import { randomUUID } from "node:crypto";
import { and, eq, lt, sql } from "drizzle-orm";
import type { ActivityTrace, readVoiceCompletion } from "../../activity/timing.js";
import { config } from "../../config/appConfig.js";
import { activity_events } from "../schema.js";
import type { DrizzleDb } from "./types.js";

export type ActivityKind = "api" | "agent" | "tool";
type ActivityEvent = typeof activity_events.$inferSelect;
type ActivityRow = Omit<ActivityEvent, "question" | "answer" | "kind" | "timing"> & { kind: ActivityKind; turn_id: string | null; endpoint_id: string | null };

const cutoff = () => new Date(Date.now() - config.telemetry.logRetentionSeconds * 1000).toISOString();

const toolActivity = sql`
  SELECT calls.id, 'tool' AS kind, calls.source, calls.app_id, apps.name AS app_name,
    calls.bot_id AS agent_id, calls.bot_name AS agent_name, turn.deployment_id,
    calls.tool_name AS target, calls.outcome, NULL AS status, calls.latency_ms AS duration_ms,
    calls.created_at, calls.turn_id, calls.endpoint_id, NULL AS started_at, NULL AS response_ms,
    turn.voice_session_id, NULL AS voice_outcome
  FROM ai_tool_calls calls
  LEFT JOIN apps ON apps.id = calls.app_id
  LEFT JOIN activity_events turn ON turn.id = calls.turn_id
`;

function cleanText(value: string | null | undefined) {
  return value?.replace(/\bBearer\s+[^\s,;]+/gi, "Bearer [redacted]")
    .replace(/\b(?:obk_|sk-)[\w-]{12,}\b/g, "[redacted]")
    .replace(/\beyJ[\w-]+\.eyJ[\w-]+\.[\w-]+\b/g, "[redacted]")
    .slice(0, 5000) ?? null;
}

export function recordActivity(
  db: DrizzleDb, entry: Omit<typeof activity_events.$inferInsert, "id" | "created_at"> & { id?: string }, trace?: ActivityTrace,
) {
  try {
    db.insert(activity_events).values({
      ...entry, id: trace?.id ?? entry.id ?? randomUUID(), created_at: new Date().toISOString(),
      ...(trace ? { started_at: trace.startedAt, timing: JSON.stringify(trace.spans) } : {}),
      question: cleanText(entry.question), answer: cleanText(entry.answer),
    }).run();
  } catch {
    console.error("[activity] Could not write an activity event");
  }
}

export type ActivityFilter = {
  kind?: ActivityKind; query?: string; hours?: number; order?: "recent" | "slowest" | "agent"; channel?: "chat" | "voice"; agentId?: string;
  source?: string; outcome?: "successful" | "unsuccessful" | "blocked";
  range?: { from: number; to: number };
};
type Stats = { count: number; p50: number | null; p95: number | null };
type TrendPoint = Stats & { start: string; failed: number };

const blocked = sql`outcome IN ('blocked', 'out_of_scope')`;
const unsuccessful = sql`outcome <> 'ok' AND NOT (${blocked})`;
const outcomeConditions = { successful: sql`outcome = 'ok'`, unsuccessful, blocked };

function eventScope(filter: ActivityFilter) {
  const now = Date.now();
  const earliest = Date.parse(cutoff());
  const from = filter.range?.from ?? (filter.hours ? now - filter.hours * 3_600_000 : earliest);
  const to = filter.range?.to ?? now + 1;
  const since = new Date(Math.max(earliest, from)).toISOString();
  const until = new Date(Math.min(to, now + 1)).toISOString();
  const search = filter.query?.toLowerCase().replace(/[\\%_]/g, "\\$&");
  return {
    since, until, from, to,
    match: sql`
      ${filter.kind ? sql`AND kind = ${filter.kind}` : sql``}
      ${filter.channel ? sql`AND kind = 'agent' AND target = ${filter.channel}` : sql``}
      ${filter.agentId ? sql`AND agent_id = ${filter.agentId}` : sql``}
      ${filter.source ? sql`AND source = ${filter.source}` : sql``}
      ${filter.outcome ? sql`AND (${outcomeConditions[filter.outcome]})` : sql``}
      ${search ? sql`AND lower(coalesce(agent_name,'') || ' ' || coalesce(app_name,'') || ' ' || target) LIKE ${"%" + search + "%"} ESCAPE char(92)` : sql``}
    `,
  };
}

function activityEntries(since: string, until: string) {
  return sql`
    SELECT id, kind, source, app_id, app_name, agent_id, agent_name, deployment_id,
      target, outcome, status, duration_ms, created_at, NULL AS turn_id, NULL AS endpoint_id,
      started_at, response_ms, voice_session_id, voice_outcome
    FROM activity_events WHERE created_at >= ${since} AND created_at < ${until}
    UNION ALL
    ${toolActivity} WHERE calls.created_at >= ${since} AND calls.created_at < ${until}
  `;
}

function timeBucket(seconds: number) {
  return sql`CAST(unixepoch(created_at) / ${seconds} AS INTEGER) * ${seconds}`;
}

function percentiles() {
  return sql`count(*) AS count,
    min(CASE WHEN rn = (sample_count * 50 + 99) / 100 THEN ms END) AS p50,
    min(CASE WHEN rn = (sample_count * 95 + 99) / 100 THEN ms END) AS p95`;
}

function activityTrend(db: DrizzleDb, filter: ActivityFilter, scope = eventScope(filter)) {
  const { from, to, since, until, match } = scope;
  const secondsPerBucket = (to - from) / (48 * 1000);
  const granularities = [1, 5, 15, 30, 60, 300, 900, 1800, 3600, 10800, 21600, 43200, 86400, 604800];
  const bucketSeconds = filter.range
    ? granularities.find(seconds => seconds >= secondsPerBucket) ?? Math.ceil(secondsPerBucket / 86400) * 86400
    : filter.hours === 1 ? 300 : filter.hours === 24 ? 3600 : 86400;
  const entries = sql`entries AS (${activityEntries(since, until)}), selected AS (SELECT * FROM entries WHERE 1=1 ${match})`;
  const trend = db.all<Stats & { bucket: number; failed: number }>(sql`
    WITH ${entries}, buckets AS (
      SELECT ${timeBucket(bucketSeconds)} AS bucket, duration_ms AS ms, outcome
      FROM selected
    ), ranked AS (
      SELECT *, row_number() OVER (PARTITION BY bucket ORDER BY ms) AS rn,
        count(*) OVER (PARTITION BY bucket) AS sample_count FROM buckets
    )
    SELECT bucket, ${percentiles()}, sum(${unsuccessful}) AS failed
    FROM ranked GROUP BY bucket ORDER BY bucket
  `);
  const byBucket = new Map(trend.map(row => [row.bucket, row]));
  const points: TrendPoint[] = [];
  const last = Math.floor((to - 1) / 1000 / bucketSeconds) * bucketSeconds;
  const first = Math.floor(from / 1000 / bucketSeconds) * bucketSeconds;
  for (let bucket = first; bucket <= last; bucket += bucketSeconds) {
    const value = byBucket.get(bucket);
    points.push({ start: new Date(bucket * 1000).toISOString(), count: value?.count ?? 0,
      p50: value?.p50 ?? null, p95: value?.p95 ?? null, failed: value?.failed ?? 0 });
  }
  return { trend: points, since, from: new Date(from).toISOString(), to: new Date(to).toISOString(), bucket_seconds: bucketSeconds };
}

export const activityRepo = {
  agents(db: DrizzleDb) {
    return db.all<{ agent_id: string; agent_name: string }>(sql`
      WITH names AS (
        SELECT agent_id, agent_name, row_number() OVER (PARTITION BY agent_id ORDER BY created_at DESC, id DESC) AS rn
        FROM activity_events WHERE kind = 'agent' AND agent_id IS NOT NULL AND created_at >= ${cutoff()}
      )
      SELECT agent_id, coalesce(agent_name, agent_id) AS agent_name FROM names WHERE rn = 1 ORDER BY agent_name COLLATE NOCASE
    `);
  },

  recent(db: DrizzleDb, filter: ActivityFilter & { limit: number; offset: number }) {
    const { since, until, match } = eventScope(filter);
    const rows = db.all<ActivityRow>(sql`
      WITH entries AS (${activityEntries(since, until)})
      SELECT * FROM entries WHERE 1=1 ${match}
      ORDER BY ${filter.order === "slowest" ? sql`duration_ms DESC,` : filter.order === "agent" ? sql`lower(coalesce(agent_name, '')), duration_ms DESC,` : sql``} created_at DESC, id DESC
      LIMIT ${filter.limit + 1} OFFSET ${filter.offset}
    `);
    return { rows: rows.slice(0, filter.limit), has_more: rows.length > filter.limit };
  },

  trend(db: DrizzleDb, filter: ActivityFilter) {
    return activityTrend(db, filter);
  },

  summary(db: DrizzleDb, filter: ActivityFilter) {
    const scope = eventScope(filter);
    const { since, until, match } = scope;
    const entries = sql`entries AS (${activityEntries(since, until)}), selected AS (SELECT * FROM entries WHERE 1=1 ${match})`;
    const totals = db.get<Stats & { failed: number }>(sql`
      WITH ${entries}, ranked AS (
        SELECT duration_ms AS ms, outcome, row_number() OVER (ORDER BY duration_ms) AS rn,
          count(*) OVER () AS sample_count FROM selected
      )
      SELECT ${percentiles()}, coalesce(sum(${unsuccessful}), 0) AS failed FROM ranked
    `)!;
    const response = db.get<Stats>(sql`
      WITH ${entries}, ranked AS (
        SELECT response_ms AS ms, row_number() OVER (ORDER BY response_ms) AS rn,
          count(*) OVER () AS sample_count FROM selected WHERE response_ms IS NOT NULL
      )
      SELECT ${percentiles()} FROM ranked
    `)!;
    const stages = db.all<Stats & { stage: string }>(sql`
      WITH ${entries}, per_event AS (
        SELECT selected.id, json_extract(span.value, '$.stage') AS stage,
          sum(json_extract(span.value, '$.duration_ms')) AS ms
        FROM selected INNER JOIN activity_events event ON event.id = selected.id, json_each(event.timing) span
        WHERE json_extract(span.value, '$.outcome') IS NOT 'skipped'
        GROUP BY selected.id, stage
      ), ranked AS (
        SELECT *, row_number() OVER (PARTITION BY stage ORDER BY ms) AS rn,
          count(*) OVER (PARTITION BY stage) AS sample_count FROM per_event
      )
      SELECT stage, ${percentiles()} FROM ranked GROUP BY stage ORDER BY p95 DESC, stage
    `);
    const agents = db.all<Stats & { agent_id: string; agent_name: string; failed: number }>(sql`
      WITH ${entries}, ranked AS (
        SELECT agent_id, agent_name, duration_ms AS ms, outcome,
          row_number() OVER (PARTITION BY agent_id ORDER BY duration_ms) AS rn,
          count(*) OVER (PARTITION BY agent_id) AS sample_count
        FROM selected WHERE kind = 'agent' AND agent_id IS NOT NULL
      )
      SELECT agent_id, coalesce(max(agent_name), agent_id) AS agent_name, ${percentiles()},
        sum(${unsuccessful}) AS failed
      FROM ranked GROUP BY agent_id ORDER BY p95 DESC, agent_name
    `);
    const models = db.all<Stats & { provider_id: string | null; provider: string | null; model: string; failed: number }>(sql`
      WITH ${entries}, calls AS (
        SELECT json_extract(span.value, '$.model.provider_id') AS provider_id,
          json_extract(span.value, '$.model.provider') AS provider,
          coalesce(json_extract(span.value, '$.model.reported'), json_extract(span.value, '$.model.requested'),
            json_extract(span.value, '$.detail')) AS model,
          json_extract(span.value, '$.duration_ms') AS ms,
          json_extract(span.value, '$.outcome') AS outcome
        FROM selected JOIN activity_events event ON event.id = selected.id, json_each(event.timing) span
        WHERE selected.kind = 'agent' AND json_extract(span.value, '$.stage') = 'llm'
      ), ranked AS (
        SELECT *, row_number() OVER (PARTITION BY provider_id, model ORDER BY ms) AS rn,
          count(*) OVER (PARTITION BY provider_id, model) AS sample_count FROM calls WHERE model IS NOT NULL
      )
      SELECT provider_id, max(provider) AS provider, model, ${percentiles()}, sum(outcome IS 'error') AS failed
      FROM ranked GROUP BY provider_id, model ORDER BY p95 DESC, model
    `);
    return { totals, response, stages, agents, models, ...activityTrend(db, filter, scope) };
  },

  workspaceTraffic(db: DrizzleDb) {
    const bucketSeconds = 3600;
    const { since, until, from, to } = eventScope({ hours: 24 });
    const rows = db.all<{
      bucket: number; count: number; api_requests: number; chat_turns: number; voice_sessions: number; failed: number;
    }>(sql`
      SELECT ${timeBucket(bucketSeconds)} AS bucket, count(*) AS count,
        sum(kind = 'api' AND target <> 'POST WebRTC offer') AS api_requests,
        sum(kind = 'agent' AND target = 'chat') AS chat_turns,
        sum(kind = 'api' AND target = 'POST WebRTC offer' AND coalesce(status BETWEEN 200 AND 299, 0)) AS voice_sessions,
        sum(outcome = 'error' AND (status IS NULL OR status >= 500)) AS failed
      FROM activity_events WHERE created_at >= ${since} AND created_at < ${until} GROUP BY bucket ORDER BY bucket
    `);
    const byBucket = new Map(rows.map(row => [row.bucket, row]));
    const first = Math.floor(Date.parse(since) / 1000 / bucketSeconds) * bucketSeconds;
    const last = Math.floor((to - 1) / 1000 / bucketSeconds) * bucketSeconds;
    const trend = [];
    for (let bucket = first; bucket <= last; bucket += bucketSeconds) {
      const row = byBucket.get(bucket);
      trend.push({ start: new Date(bucket * 1000).toISOString(), count: row?.count ?? 0, failed: row?.failed ?? 0 });
    }
    const totals = rows.reduce((sum, row) => ({
      api_requests: sum.api_requests + row.api_requests,
      chat_turns: sum.chat_turns + row.chat_turns,
      voice_sessions: sum.voice_sessions + row.voice_sessions,
      failed: sum.failed + row.failed,
    }), { api_requests: 0, chat_turns: 0, voice_sessions: 0, failed: 0 });
    return { totals, trend, bucket_seconds: bucketSeconds, from: new Date(from).toISOString(), to: new Date(to).toISOString() };
  },

  repeatedUpstreamFailures(db: DrizzleDb) {
    const { since } = eventScope({ hours: 24 });
    return db.all<{ id: string; name: string; failures: number }>(sql`
      SELECT apps.id, apps.name, count(*) AS failures
      FROM activity_events event JOIN apps ON apps.id = event.app_id
      WHERE event.created_at >= ${since} AND event.kind = 'api' AND event.status >= 500 AND apps.status = 'active'
        AND EXISTS (
          SELECT 1 FROM json_each(event.timing) span
          WHERE json_extract(span.value, '$.stage') = 'upstream' AND json_extract(span.value, '$.outcome') = 'error'
        )
      GROUP BY apps.id, apps.name HAVING count(*) >= 3
      ORDER BY failures DESC, apps.name COLLATE NOCASE
      LIMIT 5
    `);
  },

  detail(db: DrizzleDb, id: string) {
    const event = db.select().from(activity_events).where(eq(activity_events.id, id)).get();
    const since = cutoff();
    if (!event || event.created_at < since) return null;
    const tools = event.kind === "agent"
      ? db.all<ActivityRow>(sql`${toolActivity} WHERE calls.turn_id = ${id} AND calls.created_at >= ${since} ORDER BY calls.created_at, calls.id LIMIT 200`)
      : [];
    return { ...event, timing: JSON.parse(event.timing), tools };
  },

  completeVoice(db: DrizzleDb, sessionId: string, turnId: string, media: NonNullable<ReturnType<typeof readVoiceCompletion>>) {
    return db.transaction(tx => {
      const event = tx.select().from(activity_events).where(and(
        eq(activity_events.id, turnId), eq(activity_events.voice_session_id, sessionId),
      )).get();
      if (!event) return false;
      if (event.voice_outcome) return true;
      tx.update(activity_events).set({
        timing: JSON.stringify([...JSON.parse(event.timing), ...media.spans]),
        duration_ms: Math.max(event.duration_ms, media.elapsed_ms),
        response_ms: media.response_ms, voice_outcome: media.outcome,
      }).where(eq(activity_events.id, turnId)).run();
      return true;
    });
  },

  purge(db: DrizzleDb) {
    return db.delete(activity_events).where(lt(activity_events.created_at, cutoff())).run().changes;
  },
};
