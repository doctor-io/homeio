import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/server/modules/apps/shortcuts-repository", () => ({
  listDesktopShortcuts: vi.fn(),
  createDesktopShortcut: vi.fn(),
  updateDesktopShortcut: vi.fn(),
  deleteDesktopShortcut: vi.fn(),
}));

import { GET, POST } from "@/app/api/v1/shortcuts/route";
import { DELETE, PUT } from "@/app/api/v1/shortcuts/[id]/route";
import {
  createDesktopShortcut,
  deleteDesktopShortcut,
  listDesktopShortcuts,
  updateDesktopShortcut,
} from "@/lib/server/modules/apps/shortcuts-repository";

const shortcut = {
  id: "8d1f4a1e-1111-4222-8333-944455556666",
  name: "Router",
  url: "http://192.168.1.1",
  port: null,
  iconUrl: null,
  createdAt: "2026-12-09T12:00:00.000Z",
};

function jsonRequest(method: string, body: unknown) {
  return new Request("http://localhost/api/v1/shortcuts", {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const context = (id: string) => ({ params: Promise.resolve({ id }) });

describe("/api/v1/shortcuts", () => {
  it("lists the shortcuts", async () => {
    vi.mocked(listDesktopShortcuts).mockResolvedValueOnce([shortcut]);
    const response = await GET(new Request("http://localhost/api/v1/shortcuts"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: [shortcut] });
  });

  it("answers 500 instead of an empty list when the shortcuts cannot be read", async () => {
    vi.mocked(listDesktopShortcuts).mockRejectedValueOnce(new Error("connection reset"));
    const response = await GET(new Request("http://localhost/api/v1/shortcuts"));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Could not read desktop shortcuts" });
  });

  it("adds a shortcut to a URL", async () => {
    vi.mocked(createDesktopShortcut).mockResolvedValueOnce(shortcut);
    const response = await POST(jsonRequest("POST", { name: "Router", url: "http://192.168.1.1" }));
    expect(response.status).toBe(201);
    expect(createDesktopShortcut).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Router", url: "http://192.168.1.1" }),
    );
  });

  it("adds a shortcut to a port", async () => {
    vi.mocked(createDesktopShortcut).mockResolvedValueOnce({ ...shortcut, url: null, port: 8123 });
    const response = await POST(jsonRequest("POST", { name: "Home Assistant", port: 8123 }));
    expect(response.status).toBe(201);
  });

  it.each([
    [{ name: "Both", url: "http://a.local", port: 80 }, "Give either a URL or a port"],
    [{ name: "Neither" }, "Give either a URL or a port"],
    [{ name: "Script", url: "javascript:alert(1)" }, "Must be an http(s) URL"],
    [{ name: "", url: "http://a.local" }, "Name is required"],
    [{ name: "Big port", port: 70000 }, undefined],
  ])("refuses %j", async (body, message) => {
    const response = await POST(jsonRequest("POST", body));
    expect(response.status).toBe(400);
    const json = (await response.json()) as { error: string };
    if (message) expect(json.error).toBe(message);
    expect(createDesktopShortcut).not.toHaveBeenCalled();
  });

  it("updates a shortcut, or answers 404 for an unknown id", async () => {
    vi.mocked(updateDesktopShortcut).mockResolvedValueOnce({ ...shortcut, name: "Gateway" });
    const ok = await PUT(jsonRequest("PUT", { name: "Gateway", url: "http://192.168.1.1" }), context(shortcut.id));
    expect(ok.status).toBe(200);

    vi.mocked(updateDesktopShortcut).mockResolvedValueOnce(null);
    const missing = await PUT(jsonRequest("PUT", { name: "Gateway", url: "http://192.168.1.1" }), context(shortcut.id));
    expect(missing.status).toBe(404);
  });

  it("removes a shortcut", async () => {
    vi.mocked(deleteDesktopShortcut).mockResolvedValueOnce(true);
    const response = await DELETE(new Request("http://localhost", { method: "DELETE" }), context(shortcut.id));
    expect(response.status).toBe(204);
  });

  it("rejects an id that is not one", async () => {
    const response = await DELETE(new Request("http://localhost", { method: "DELETE" }), context("../etc"));
    expect(response.status).toBe(404);
    expect(deleteDesktopShortcut).not.toHaveBeenCalled();
  });
});
