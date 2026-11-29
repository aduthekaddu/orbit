export const mockGithubToken: string;

export type MockMcpRequest = {
  http?: string;
  method?: string;
  authorized: boolean;
  readonly: string;
  toolsets: string;
  tools: string;
};

export type MockMcpHold = {
  arrived: Promise<void>;
  release: () => void;
};

export type MockMcp = {
  url: string;
  token: string;
  requests: MockMcpRequest[];
  openSessions: () => number;
  listCount: () => number;
  callCount: () => number;
  closeCount: () => number;
  holdStart: () => () => void;
  holdMethod: (method: string) => MockMcpHold;
  holdInitializeResponse: () => MockMcpHold;
  close: () => Promise<void>;
};

export type GenericMockMcp = {
  urls: Record<"none" | "bearer" | "other" | "oauth" | "redirect", string>;
  bearer: string;
  otherBearer: string;
  requests: { endpoint: string; http?: string; method?: string; headers: string[]; credentialMatched: boolean; privateHeadersAbsent: boolean }[];
  calls: { name: string; args: Record<string, string> }[];
  tokenRequests: () => number;
  note: () => string | null;
  resetNote: () => void;
  setCatalog: (version: "original" | "changed" | "collisions" | "oversized" | "sensitive-definition") => void;
  setDelivery: (mode: "normal" | "fail-list" | "drop" | "unauthorized-after-call" | "large-output" | "sensitive-output") => void;
  holdList: () => MockMcpHold;
};

export function startMockMcp(options: { port?: number; generic: true }): Promise<MockMcp & { generic: GenericMockMcp }>;
export function startMockMcp(options?: { port?: number; generic?: false }): Promise<MockMcp>;
