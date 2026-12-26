"use client";

import { copyText } from "@/lib/client/copy-text";
import { HomeioIcon } from "@/components/icons/homeio-icon";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import type { McpKey, McpKeyCreated, McpOverview, McpScope } from "@/lib/shared/contracts/mcp";
import { cn } from "@/lib/utils";
import { throwIfElevationRequired } from "@/modules/auth/elevation/elevation-error";
import { useElevation } from "@/modules/auth/elevation/elevation-provider";
import { FIELD, Notice, PRIMARY_BUTTON, SECONDARY_BUTTON, errorText } from "@/modules/settings/components/settings-parts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

// "AI assistants" from the Settings boards: connect one (name, read only or read and act),
// copy its key once with the config for the assistant, then manage access
// and see what they looked at.

export const MCP_QUERY_KEY = ["settings", "mcp"] as const;

async function readJson<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const payload = await throwIfElevationRequired(response);
    throw new Error(payload.error ?? `Request failed (${response.status})`);
  }
  return ((await response.json()) as { data: T }).data;
}

export function useMcpOverview() {
  return useQuery({
    queryKey: MCP_QUERY_KEY,
    queryFn: async () => readJson<McpOverview>(await fetch("/api/v1/mcp", { cache: "no-store" })),
  });
}

type Assistant = "desktop" | "code" | "other";

const ASSISTANTS: { id: Assistant; label: string }[] = [
  { id: "desktop", label: "Claude Desktop" },
  { id: "code", label: "Claude Code" },
  { id: "other", label: "Other assistants" },
];

function endpoint() {
  return typeof window === "undefined" ? "https://homeio.local/api/mcp" : `${window.location.origin}/api/mcp`;
}

/** Pinned: npx would otherwise run whatever was published last. 0.15.1 is the version tested with Homeio. */
const MCP_REMOTE = "mcp-remote@0.15.1";

export function mcpConfig(assistant: Assistant, key: string, url = endpoint()) {
  if (assistant === "code") return `claude mcp add --transport http homeio ${url} --header "Authorization: Bearer ${key}"`;
  if (assistant === "other") return `URL:     ${url}\nHeader:  Authorization: Bearer ${key}\nTransport: Streamable HTTP`;
  // Claude Desktop's config only starts local servers: mcp-remote bridges it to this
  // HTTP endpoint and carries the key. Plain http (homeio.local) needs --allow-http.
  const args = ["-y", MCP_REMOTE, url, "--header", `Authorization: Bearer ${key}`, ...(url.startsWith("http:") ? ["--allow-http"] : [])];
  return JSON.stringify({ mcpServers: { homeio: { command: "npx", args } } }, null, 2);
}

const HOW_TO: Record<Assistant, string> = {
  desktop: "In Claude Desktop: Settings › Developer › Edit config, paste, then restart it. It needs Node.js on that computer.",
  code: "Run it in a terminal on the computer where you use Claude Code.",
  other: "Any assistant that speaks MCP over HTTP: give it this address and header.",
};

function ago(iso: string | null) {
  if (!iso) return "never used";
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (minutes < 1) return "used just now";
  if (minutes < 60) return `used ${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `used ${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "used yesterday" : `used ${days} days ago`;
}

export const SCOPES: { id: McpScope; label: string; sub: string }[] = [
  { id: "read", label: "Read only", sub: "Server health, apps and their logs, disks, network, security and backups." },
  {
    id: "act",
    label: "Read and act",
    sub: "Start, stop, restart, install, update and remove apps, run a backup. Each one waits for your OK on this screen.",
  },
];

/** "2 assistants can read this server. None can change it." / "… Claude on my Mac can also act, after asking you each time." */
export function manageSubtitle(keys: McpKey[]) {
  if (keys.length === 0) return "No assistant can read this server yet.";
  const actors = keys.filter((key) => key.scope === "act").map((key) => key.name);
  if (actors.length === 0) {
    return `${keys.length} ${keys.length === 1 ? "assistant can" : "assistants can"} read this server. None can change it.`;
  }
  const names = actors.length === 1 ? actors[0] : `${actors.slice(0, -1).join(", ")} and ${actors.at(-1)}`;
  return `${keys.length} ${keys.length === 1 ? "assistant" : "assistants"}. ${names} can also act, after asking you each time.`;
}

export const TINTS = ["#D97757", "#1A66E0", "#16A34A", "#8B5CF6", "#E08A00"];

function Header({ title, sub }: { title: string; sub: string }) {
  return (
    <div className="flex items-center gap-3.5">
      <HomeioIcon name="category-ai" size={56} />
      <div className="flex min-w-0 flex-col gap-1">
        <DialogTitle className="text-[28px] leading-tight font-extrabold tracking-[-0.02em]">{title}</DialogTitle>
        <DialogDescription className="text-[15px] font-medium text-fg-2">{sub}</DialogDescription>
      </div>
    </div>
  );
}

function CopyButton({ text, className }: { text: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => void copyText(text).then(setCopied)}
      className={className}
    >
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

export function AiAssistantsDialog({
  open,
  startOn,
  onOpenChange,
}: {
  open: boolean;
  /** Connect straight away when nothing is connected yet, as the tile's "Connect" says. */
  startOn: "connect" | "manage";
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const { runElevated } = useElevation();
  const overview = useMcpOverview();
  // Null until the user moves: the dialog then opens where the tile says.
  const [chosen, setStep] = useState<"connect" | "key" | "manage" | null>(null);
  const step = chosen ?? startOn;
  const [name, setName] = useState("Claude on my Mac");
  const [scope, setScope] = useState<McpScope>("read");
  const [created, setCreated] = useState<McpKeyCreated | null>(null);
  const [assistant, setAssistant] = useState<Assistant>("desktop");

  const refresh = () => queryClient.invalidateQueries({ queryKey: MCP_QUERY_KEY });
  const create = useMutation({
    mutationFn: () =>
      runElevated(async () =>
        readJson<McpKeyCreated>(
          await fetch("/api/v1/mcp/keys", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ name, scope }),
          }),
        ),
      ),
    onSuccess: (result) => {
      setCreated(result);
      setStep("key");
      void refresh();
    },
  });
  const remove = useMutation({
    mutationFn: async (key: McpKey) => readJson(await fetch(`/api/v1/mcp/keys/${encodeURIComponent(key.id)}`, { method: "DELETE" })),
    onSuccess: () => void refresh(),
  });
  const toggle = useMutation({
    mutationFn: async (enabled: boolean) =>
      readJson<McpOverview>(
        await fetch("/api/v1/mcp", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled }) }),
      ),
    onSuccess: (data) => queryClient.setQueryData(MCP_QUERY_KEY, data),
  });

  const close = (next: boolean) => {
    if (next) return;
    onOpenChange(false);
    // The key is gone from memory once the dialog closes: it was shown once.
    setCreated(null);
    setStep(null);
    create.reset();
  };

  const keys = overview.data?.keys ?? [];
  const count = keys.length;

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent
        showCloseButton={false}
        className={cn("max-h-[90vh] gap-[18px] overflow-y-auto p-7 pb-6 font-sans", step === "connect" ? "sm:max-w-[600px]" : "sm:max-w-[640px]")}
      >
        {step === "connect" ? (
          <>
            <Header title="Connect an AI assistant" sub="Claude, ChatGPT or another assistant can see how this server is doing and help you fix it." />
            <label className="flex flex-col gap-2 text-sm font-extrabold">
              Name
              <input value={name} onChange={(event) => setName(event.target.value)} aria-label="Name" className={cn(FIELD, "h-12 text-[15px] font-bold")} />
              <span className="text-[13px] font-semibold text-fg-2">So you can tell your assistants apart, and remove one later.</span>
            </label>
            <div role="radiogroup" aria-label="What it can do" className="flex flex-col gap-2">
              <span className="text-sm font-extrabold">What it can do</span>
              <div className="flex flex-col gap-2.5 sm:flex-row">
                {SCOPES.map((option) => (
                  <label
                    key={option.id}
                    className={cn(
                      "flex flex-1 cursor-pointer flex-col gap-1.5 rounded-[18px] border-2 px-4 py-3.5",
                      scope === option.id ? "border-accent-fill bg-accent-soft" : "border-line",
                    )}
                  >
                    <span className="flex items-center gap-2 text-[15px] font-extrabold">
                      <input
                        type="radio"
                        name="scope"
                        checked={scope === option.id}
                        onChange={() => setScope(option.id)}
                        className="m-0 accent-[#1A66E0]"
                      />
                      {option.label}
                    </span>
                    <span className="text-[13px] font-semibold text-fg-2">{option.sub}</span>
                  </label>
                ))}
              </div>
            </div>
            <div className="flex items-start gap-3 rounded-[18px] bg-bg px-4 py-3.5">
              <HomeioIcon name="firewall" size={32} />
              <span className="flex flex-col gap-0.5">
                <span className="text-sm font-extrabold">Never, whatever the key</span>
                <span className="text-[13px] font-semibold text-fg-2">
                  Format or wipe a disk, delete files, change the firewall, open a terminal or reset the server.
                </span>
              </span>
            </div>
            {create.error && !(create.error instanceof Error && create.error.name === "ElevationCancelledError") ? (
              <Notice tone="bad">{errorText(create.error)}</Notice>
            ) : null}
            <div className="flex items-center justify-end gap-2.5">
              <button type="button" className={SECONDARY_BUTTON} onClick={() => (count > 0 ? setStep("manage") : close(false))}>
                Cancel
              </button>
              <button type="button" className={PRIMARY_BUTTON} disabled={!name.trim() || create.isPending} onClick={() => create.mutate()}>
                {create.isPending ? "Creating…" : "Create a key"}
              </button>
            </div>
          </>
        ) : null}

        {step === "key" && created ? (
          <>
            <Header title="Copy the key now" sub="It is shown this once. Homeio only keeps a fingerprint of it." />
            <div className="flex h-[52px] items-center gap-2.5 rounded-2xl border border-line-strong bg-surface pr-1.5 pl-4">
              <span className="min-w-0 flex-1 truncate font-mono text-sm">{created.key}</span>
              <CopyButton text={created.key} className="h-10 rounded-full bg-accent-fill px-[18px] text-sm font-extrabold text-white hover:brightness-110" />
            </div>
            <div className="flex flex-col gap-2.5">
              <span className="text-sm font-extrabold">Add it to your assistant</span>
              <div role="tablist" aria-label="Assistant" className="flex gap-0.5 self-start rounded-[20px] bg-window-control p-1">
                {ASSISTANTS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={assistant === item.id}
                    onClick={() => setAssistant(item.id)}
                    className={cn(
                      "h-8 rounded-2xl px-3.5 text-[13px]",
                      assistant === item.id ? "bg-surface font-extrabold shadow-[0_1px_3px_rgba(17,19,24,0.12)]" : "font-semibold hover:bg-hover",
                    )}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <div className="relative rounded-2xl bg-[#1B1C22] px-[18px] py-4 pr-20 font-mono text-[13px] leading-relaxed whitespace-pre-wrap break-all text-[#E6E8EE] dark:bg-[#111216]">
                {mcpConfig(assistant, created.key)}
                <CopyButton
                  text={mcpConfig(assistant, created.key)}
                  className="absolute top-2.5 right-2.5 h-8 rounded-full bg-white/12 px-3 font-sans text-[13px] font-extrabold text-white hover:bg-white/20"
                />
              </div>
              <span className="text-[13px] font-semibold text-fg-2">
                {HOW_TO[assistant]} Away from home, use your Tailscale or public address instead of this one.
              </span>
            </div>
            <div className="flex justify-end">
              <button type="button" className={PRIMARY_BUTTON} onClick={() => setStep("manage")}>
                Done
              </button>
            </div>
          </>
        ) : null}

        {step === "manage" ? (
          <>
            <Header
              title="AI assistants"
              sub={manageSubtitle(keys)}
            />
            <div className="flex items-center gap-3">
              <span className="flex flex-1 flex-col">
                <span className="text-[15px] font-extrabold">Allow AI assistants</span>
                <span className="text-[13px] font-semibold text-fg-2">Turning this off stops every key at once. They come back when you turn it on.</span>
              </span>
              <Switch
                aria-label="Allow AI assistants"
                checked={overview.data?.enabled ?? true}
                disabled={!overview.data || toggle.isPending}
                onCheckedChange={(next) => toggle.mutate(next)}
              />
            </div>
            {count > 0 ? (
              <div className="flex flex-col rounded-[18px] bg-bg px-4 py-1">
                {keys.map((key, at) => (
                  <div key={key.id} className={cn("flex min-h-16 items-center gap-3", at < keys.length - 1 && "border-b border-line")}>
                    <span
                      className="flex size-10 shrink-0 items-center justify-center rounded-xl text-base font-extrabold text-white"
                      style={{ background: TINTS[at % TINTS.length] }}
                    >
                      {key.name.trim().charAt(0).toUpperCase() || "A"}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="truncate text-[15px] font-extrabold">{key.name}</span>
                      <span className="truncate text-[13px] font-semibold text-fg-2">
                        {[key.scope === "act" ? "Read and act" : "Read only", ago(key.lastUsedAt), key.requestsToday ? `${key.requestsToday} requests today` : null, `key …${key.keyHint}`]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </span>
                    <button
                      type="button"
                      disabled={remove.isPending}
                      onClick={() => remove.mutate(key)}
                      className="h-9 rounded-full bg-danger-soft px-3.5 text-sm font-extrabold text-danger-ink hover:brightness-95 disabled:opacity-50"
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            ) : null}
            {(overview.data?.activity.length ?? 0) > 0 ? (
              <div className="flex flex-col gap-2">
                <span className="text-sm font-extrabold">What they looked at</span>
                <div className="flex flex-col gap-0.5 rounded-2xl bg-[#1B1C22] px-4 py-3 font-mono text-[12.5px] leading-relaxed text-[#E6E8EE] dark:bg-[#111216]">
                  {overview.data!.activity.slice(0, 6).map((entry) => (
                    <span key={`${entry.at}-${entry.tool}`} className="truncate">
                      {new Date(entry.at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}  {entry.keyName.padEnd(20).slice(0, 20)}  {entry.tool}
                      {entry.detail ? ` ${entry.detail}` : ""}
                    </span>
                  ))}
                </div>
              </div>
            ) : null}
            <div className="flex items-center justify-end gap-2.5">
              <button
                type="button"
                className={SECONDARY_BUTTON}
                onClick={() => {
                  setName("Claude on my Mac");
                  setScope("read");
                  setStep("connect");
                }}
              >
                Connect another
              </button>
              <button type="button" className={PRIMARY_BUTTON} onClick={() => close(false)}>
                Done
              </button>
            </div>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
