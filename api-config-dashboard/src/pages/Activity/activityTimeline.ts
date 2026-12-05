export type TimeWindow = { from: number; to: number };

export function windowFor({ from, to, trend, bucket_seconds }: {
  from?: string; to?: string; trend: { start: string }[]; bucket_seconds: number;
}): TimeWindow | undefined {
  const start = Date.parse(from ?? trend[0]?.start ?? "");
  const last = trend[trend.length - 1];
  const end = to ? Date.parse(to) : Date.parse(last?.start ?? "") + bucket_seconds * 1000;
  return Number.isFinite(start) && Number.isFinite(end) && start < end ? { from: start, to: end } : undefined;
}

export function timeAxis({ from, to }: TimeWindow) {
  const span = to - from;
  const day = 86_400_000;
  const needsDates = span >= day || new Date(from).toDateString() !== new Date(to).toDateString();
  return new Intl.DateTimeFormat(undefined, {
    ...(needsDates ? { month: "short", day: "numeric", ...(span >= 365 * day ? { year: "numeric" } : {}) } as const : {}),
    ...(span < 7 * day ? { hour: "numeric", minute: "2-digit", ...(span < 120_000 ? { second: "2-digit" } as const : {}) } as const : {}),
  });
}
