/** An AI assistant's key, as Settings shows it. The key itself is never sent back. */
export type McpKey = {
  id: string;
  name: string;
  /** Last four characters of the key. */
  keyHint: string;
  scope: "read";
  createdAt: string;
  lastUsedAt: string | null;
  requestsToday: number;
};

export type McpActivityEntry = {
  at: string;
  keyName: string;
  tool: string;
  detail: string | null;
};

export type McpOverview = {
  enabled: boolean;
  keys: McpKey[];
  activity: McpActivityEntry[];
};

/** Returned once, when a key is made. */
export type McpKeyCreated = { key: string; record: McpKey };
