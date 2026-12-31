import type { IncomingMessage, Server } from "http";
import { connect } from "node:net";
import { parse } from "node:url";
import type { Duplex } from "stream";
import { WebSocketServer, type WebSocket } from "ws";
import { serverEnv } from "@/lib/server/env";
import { closeUpgradeSocket, isSameOriginUpgrade, parseCookies } from "@/lib/server/http/upgrade-auth";
import {
  getAuthCookieName,
  haSessionTokensFromHeader,
} from "@/lib/server/modules/auth/cookies";
import { authenticateSession } from "@/lib/server/modules/auth/service";
import { gatedRequests } from "@/lib/server/modules/integrations/app-gate-registry";
import { knownIds, vncPort } from "./libvirt";

const PATH = /^\/api\/v1\/machines\/([a-z0-9-]+)\/console$/;

/**
 * The machine console: noVNC in the browser, relayed here to the machine's VNC
 * port, which libvirt binds to 127.0.0.1 only. Same checks as the terminal:
 * Homeio's own page and a signed-in session.
 */
export function initializeMachineConsole(server: Server) {
  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (gatedRequests.has(request)) return;
    const match = PATH.exec(parse(request.url || "").pathname ?? "");
    if (!match) return;
    if (serverEnv.DEMO_MODE) return closeUpgradeSocket(socket, 403, "Machines are disabled in demo mode");
    if (!isSameOriginUpgrade(request)) return closeUpgradeSocket(socket, 403, "Forbidden");
    const id = match[1];

    void (async () => {
      const session = await authenticateSession(
        parseCookies(request.headers.cookie)[getAuthCookieName()] ?? null,
        haSessionTokensFromHeader(request.headers.cookie),
      );
      if (!session || session.locked) return closeUpgradeSocket(socket, 401, "Unauthorized");
      if (!(await knownIds()).includes(id)) return closeUpgradeSocket(socket, 404, "No such machine");
      const port = await vncPort(id);
      if (!port) return closeUpgradeSocket(socket, 409, "The machine is off");

      wss.handleUpgrade(request, socket, head, (ws: WebSocket) => {
        const vnc = connect(port, "127.0.0.1");
        vnc.on("data", (chunk) => ws.readyState === ws.OPEN && ws.send(chunk));
        ws.on("message", (data: Buffer) => vnc.write(data));
        const close = () => {
          vnc.destroy();
          if (ws.readyState === ws.OPEN) ws.close();
        };
        vnc.on("close", close);
        vnc.on("error", close);
        ws.on("close", close);
        ws.on("error", close);
      });
    })().catch(() => closeUpgradeSocket(socket, 500, "Internal Server Error"));
  });
}
