import type { PaseoApi } from "@getpaseo/client";

/**
 * Narrow structural view of `PaseoApi` used by server helpers so production code passes
 * `context.paseo` directly while unit tests can supply minimal fakes.
 */
export type PaseoLike = Pick<PaseoApi, "agents" | "workspaces" | "providers">;

export interface RealtimeToolDefinition {
  type: "function";
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}
