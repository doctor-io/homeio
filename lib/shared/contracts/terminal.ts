export type TerminalOutputLine = {
  type: "output" | "error" | "info" | "warn";
  content: string;
};

export type TerminalExecuteRequest = {
  command: string;
  cwd?: string;
  history?: string[];
};

export type TerminalExecuteResult = {
  cwd: string;
  lines: TerminalOutputLine[];
  exitCode: number | null;
  durationMs: number;
};

export type TerminalServiceErrorCode =
  | "invalid_request"
  | "forbidden_command"
  | "command_not_found"
  | "execution_failed"
  | "timeout";

/** Settings › Advanced › Terminal account (#103). */
export type TerminalAccountState = {
  /** False on Docker, or when Homeio does not run as root and so can open no other account. */
  available: boolean;
  reason: string | null;
  /** The account the Terminal opens as now. */
  account: string;
  /** Accounts that can sign in on this server; root first. */
  accounts: { name: string; root: boolean }[];
  /** Switching to root asks for the authenticator code too. */
  needsCode: boolean;
};
