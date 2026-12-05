export const path = "/__config/admin/logging";
export const categories = {
  api: "Gateway API", agent: "Agent", tool: "Tool", authentication: "Authentication",
  model: "Model", upstream: "Upstream", relay: "Relay", system: "Dashboard and health",
} as const;
export const directions = { inbound: "Inbound", outbound: "Outbound", internal: "Internal" } as const;
export const modes = { off: "Off", metadata: "Metadata only", request: "Request body", response: "Response body", full: "Both bodies" } as const;

export type Category = keyof typeof categories;
export type Direction = keyof typeof directions;
export type Mode = keyof typeof modes;
export type Log = {
  id: string; request_id: string; category: Category; direction: Direction; target: string; method: string | null;
  rule_id: string | null; rule_name: string | null;
  status: number | null; outcome: string; duration_ms: number; started_at: string;
  has_request_body?: number; has_response_body?: number;
};
export type LogDetail = Log & { detail: {
  capture?: { mode: Mode; protected: boolean };
  request_headers?: Record<string, string>; response_headers?: Record<string, string>;
  request?: { value?: unknown; omitted?: string }; response?: { value?: unknown; omitted?: string };
} };
