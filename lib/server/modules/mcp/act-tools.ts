import "server-only";

import { logServerAction } from "@/lib/server/logging/logger";
import { findApp, McpToolError } from "@/lib/server/modules/mcp/tools";
import { getStoreAppDetail, startAppLifecycleAction } from "@/lib/server/modules/store/service";
import { runSystemBackupNow } from "@/lib/server/modules/system/backup-service";
import type { StoreOperationAction } from "@/lib/shared/contracts/apps";

// The tools a "Read and act" key adds. None of them runs on the call: each one
// prepares a request the owner allows or denies in Homeio, and only Allow runs
// `perform`. What no key can ever do (format a disk, delete files, the
// firewall, a terminal, a reset) simply has no tool here.

export type McpActRequest = {
  /** "restart Jellyfin": completes "<assistant> wants to …". */
  title: string;
  appId: string | null;
  logoUrl: string | null;
  /** What happens if the owner allows it, in Homeio's words. */
  happens: string;
  perform: () => Promise<string>;
};

export type McpActTool = {
  name: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required: string[] };
  destructive?: boolean;
  /** Checks the arguments now, so a wrong app fails before anyone is asked. */
  prepare: (args: Record<string, unknown>) => Promise<McpActRequest>;
  detail: (args: Record<string, unknown>) => string | null;
};

const REASON = {
  type: "string",
  description: "Why, in a sentence or two the owner will read before deciding (what you saw, what this fixes).",
};

const appArg = (description: string) => ({
  type: "object" as const,
  properties: { app: { type: "string", description }, reason: REASON },
  required: ["app", "reason"],
});

const appDetail = (args: Record<string, unknown>) => (typeof args.app === "string" ? args.app : null);

async function queue(appId: string, action: StoreOperationAction, extra: { removeVolumes?: boolean } = {}) {
  const { operationId } = await startAppLifecycleAction({ appId, action, ...extra });
  return `Started (operation ${operationId}). Call operations with app "${appId}" to follow it.`;
}

function lifecycleTool(
  action: "start" | "stop" | "restart",
  description: string,
  happens: (name: string) => string,
): McpActTool {
  return {
    name: `app_${action}`,
    description: `${description} The owner must allow it in Homeio first.`,
    inputSchema: appArg("App id or name, as apps_list shows them"),
    detail: appDetail,
    async prepare(args) {
      const app = await findApp(args.app);
      return {
        title: `${action} ${app.name}`,
        appId: app.id,
        logoUrl: app.logoUrl ?? null,
        happens: happens(app.name),
        perform: () => queue(app.id, action),
      };
    },
  };
}

const appUpdate: McpActTool = {
  name: "app_update",
  description: "Pull the newest image of an app and restart it on it. The owner must allow it in Homeio first.",
  inputSchema: appArg("App id or name, as apps_list shows them"),
  detail: appDetail,
  async prepare(args) {
    const app = await findApp(args.app);
    return {
      title: `update ${app.name}`,
      appId: app.id,
      logoUrl: app.logoUrl ?? null,
      happens: `Homeio downloads the newest ${app.name} and restarts it on it. Its settings and data stay.`,
      perform: () => queue(app.id, "update"),
    };
  },
};

const appInstall: McpActTool = {
  name: "app_install",
  description: "Install an app from Homeio's store with its default settings. The owner must allow it in Homeio first.",
  inputSchema: {
    type: "object",
    properties: { app: { type: "string", description: "Store app id" }, reason: REASON },
    required: ["app", "reason"],
  },
  detail: appDetail,
  async prepare(args) {
    const appId = typeof args.app === "string" ? args.app.trim() : "";
    const detail = appId ? await getStoreAppDetail(appId) : null;
    if (!detail) throw new McpToolError(`No app "${appId}" in Homeio's store sources.`);
    if (detail.status !== "not_installed") throw new McpToolError(`${detail.name} is already installed (${detail.status}).`);
    return {
      title: `install ${detail.name}`,
      appId: detail.id,
      logoUrl: detail.logoUrl,
      happens: `Homeio downloads ${detail.name} and starts it with its default settings. You can change them afterwards.`,
      perform: () => queue(detail.id, "install"),
    };
  },
};

const appUninstall: McpActTool = {
  name: "app_uninstall",
  description: "Remove an app. Its data folder is kept. The owner must allow it in Homeio first.",
  inputSchema: appArg("App id or name, as apps_list shows them"),
  destructive: true,
  detail: appDetail,
  async prepare(args) {
    const app = await findApp(args.app);
    return {
      title: `remove ${app.name}`,
      appId: app.id,
      logoUrl: app.logoUrl ?? null,
      happens: `${app.name} stops and is removed. Its data folder stays on the disk.`,
      // ponytail: never removes volumes; deleting data is on the "never" list.
      perform: () => queue(app.id, "uninstall", { removeVolumes: false }),
    };
  },
};

const backupRun: McpActTool = {
  name: "backup_run",
  description: "Back up Homeio's settings and apps now, where Settings › Backup says. The owner must allow it in Homeio first.",
  inputSchema: { type: "object", properties: { reason: REASON }, required: ["reason"] },
  detail: () => null,
  async prepare() {
    return {
      title: "run a backup",
      appId: null,
      logoUrl: null,
      happens: "Homeio backs up its settings and apps now, where Settings › Backup says. Apps keep running.",
      async perform() {
        // A backup takes minutes: started here, followed through the backups list.
        void runSystemBackupNow().catch((error) =>
          logServerAction({
            level: "error",
            layer: "service",
            action: "mcp.backup-run",
            status: "error",
            message: "Backup asked by an AI assistant failed",
            error,
          }),
        );
        return "Backup started. homeio_overview shows the last backup once it is done.";
      },
    };
  },
};

export const MCP_ACT_TOOLS: McpActTool[] = [
  lifecycleTool("start", "Start a stopped app.", (name) => `${name} starts. Nothing else changes.`),
  lifecycleTool("stop", "Stop an app.", (name) => `${name} stops until someone starts it again. Its data stays.`),
  lifecycleTool("restart", "Restart an app.", (name) => `${name} stops and starts again. Anyone using it loses a few seconds.`),
  appUpdate,
  appInstall,
  appUninstall,
  backupRun,
];
