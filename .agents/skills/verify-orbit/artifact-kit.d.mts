// The types src/lib/artifact-kit.test.ts reads. The scenarios that use the rest of the kit are plain .mjs and are not type-checked.
type Json = Record<string, unknown>;

interface ApiResponse {
  ok(): boolean;
  status(): number;
  json(): Promise<unknown>;
}

interface ScopePage {
  request: {
    get(url: string): Promise<ApiResponse>;
    patch(url: string, init: { data: unknown; headers?: Record<string, string> }): Promise<ApiResponse>;
    delete(url: string, init?: { headers?: Record<string, string> }): Promise<ApiResponse>;
  };
}

export interface ScenarioScope {
  chats: string[];
  track(id: string): string;
  setPrefs(data: Json): Promise<void>;
  cleanup(): Promise<void>;
}

export function scenarioScope(page: ScopePage, origin: string): ScenarioScope;

/** Runs in the page: the problems an edge tap finds, or with `mode: "points"` the points to tap. */
export function edgeProbeIn(options: { selector?: string; inset?: number; mode?: "hit" | "points" }): string[];
