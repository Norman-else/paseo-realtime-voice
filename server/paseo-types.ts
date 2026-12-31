import type { PluginServerContext } from "@getpaseo/plugin/server";

/**
 * Narrow structural view of `PluginServerContext["paseo"]` used by server helpers so production
 * code passes `context.paseo` directly while unit tests can supply minimal fakes.
 */
export type PaseoLike = Pick<PluginServerContext["paseo"], "agents" | "workspaces" | "providers">;

export interface RealtimeToolDefinition {
  type: "function";
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}
