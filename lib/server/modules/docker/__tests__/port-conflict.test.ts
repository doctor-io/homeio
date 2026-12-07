import { describe, expect, it } from "vitest";
import { portConflictMessage } from "@/lib/server/modules/docker/port-conflict";

describe("portConflictMessage", () => {
  it.each([
    ["Error response from daemon: Bind for 0.0.0.0:8085 failed: port is already allocated", "8085"],
    ["failed to bind host port 0.0.0.0:8085/tcp: address already in use", "8085"],
    ["Error: listen EADDRINUSE: address already in use :::3000", "3000"],
    ["nginx: [emerg] bind() to [::]:80 failed (98: Address already in use)", "80"],
  ])("names the port in %s", (text, port) => {
    expect(portConflictMessage(text)).toMatch(new RegExp(`^Port ${port} is already in use`));
  });

  it("does not take a timestamp for a port", () => {
    expect(portConflictMessage("[10:00:01][ERROR] Address already in use (os error 98)")).toMatch(/^A port the app needs/);
  });

  it("returns null when nothing conflicts", () => {
    expect(portConflictMessage("no such image")).toBeNull();
  });
});
