export type McpScope = "read" | "act";

/** An AI assistant's key, as Settings shows it. The key itself is never sent back. */
export type McpKey = {
  id: string;
  name: string;
  /** Last four characters of the key. */
  keyHint: string;
  /** "act" keys may also ask to change things, each time with the owner's OK. */
  scope: McpScope;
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

/** An assistant asking to change something, waiting for the owner's Allow or Deny. */
export type McpApproval = {
  id: string;
  keyId: string;
  keyName: string;
  /** The tool it called, e.g. app_restart. */
  tool: string;
  /** "restart Jellyfin": completes "<assistant> wants to …". */
  title: string;
  /** The app it is about, for the logo; null for server-wide actions. */
  appId: string | null;
  logoUrl: string | null;
  /** Why, in the assistant's own words. */
  reason: string;
  /** What happens if the owner allows it, in Homeio's words. */
  happens: string;
  requestedAt: string;
  expiresAt: string;
};
