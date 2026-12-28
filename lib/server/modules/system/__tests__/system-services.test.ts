import { beforeEach, describe, expect, it, vi } from "vitest";
import { isLiteralService, parseServiceJournal, parseServiceList, parseServiceProperties } from "@/lib/server/modules/system/system-service-parser";
import type { HostServiceActionRequest } from "@/lib/shared/contracts/system-services";

const f = vi.hoisted(() => ({ demo: false, container: false, allowed: "", run: vi.fn() }));
vi.mock("@/lib/server/env", () => ({ serverEnv: { get DEMO_MODE() { return f.demo; }, get HOMEIO_MANAGED_SYSTEM_SERVICES() { return f.allowed; } } }));
vi.mock("@/lib/server/modules/system/update-service", () => ({ isContainerRuntime: () => f.container }));
vi.mock("@/lib/server/platform/process", () => ({ run: f.run }));

import { getHostServices, getHostService, getHostServiceLogs, performHostServiceAction } from "@/lib/server/modules/system/system-services";

const list = "docker.service loaded active running Docker\ncups.service loaded inactive dead Print service\nexample.service loaded failed failed Example";
const files = "docker.service enabled enabled\ncups.service disabled disabled\nexample.service static -";
const props = (patch: Record<string, string> = {}) => Object.entries({
  Id: "cups.service", Names: "cups.service", Description: "Print service", LoadState: "loaded",
  ActiveState: "active", SubState: "running", UnitFileState: "enabled", MainPID: "1452",
  ActiveEnterTimestamp: "Sat 2026-12-26 21:42:00 UTC", CanStart: "yes", CanStop: "yes",
  RefuseManualStart: "no", RefuseManualStop: "no", ...patch,
}).map(([key, value]) => `${key}=${value}`).join("\n");
const output = (stdout = "", stderr = "") => ({ stdout, stderr, exitCode: 0 });
const logEntry = JSON.stringify({ MESSAGE: "Started CUPS Scheduler", __REALTIME_TIMESTAMP: "1798321320000000", _HOSTNAME: "private-machine", _BOOT_ID: "secret-id" });
const request = (action: HostServiceActionRequest["action"] = "restart", unit = "cups.service"): HostServiceActionRequest => ({ unit, action, confirmed: true });

describe("system service output parsing", () => {
  it.each(["--help", "-foo.service", "foo*.service", "foo?.service", "foo[1].service", "/tmp/x.service", "foo@.service", "foo.service\n", "foo.service bar.service", "foo\\x2dbar.service", "docker.socket"])("rejects non-literal service %s", (unit) => {
    expect(isLiteralService(unit)).toBe(false);
  });
  it("accepts exact units and instances", () => {
    expect(isLiteralService("cups.service")).toBe(true);
    expect(isLiteralService("foo@instance.service")).toBe(true);
    expect(isLiteralService("foo-bar.service")).toBe(true);
  });
  it("parses list rows and startup states; doesn't invent unknown startup", () => {
    const result = parseServiceList(list, files);
    expect(result.partial).toBe(false);
    expect(result.rows).toMatchObject([
      { unit: "docker.service", activeState: "active", startup: "enabled" },
      { unit: "cups.service", activeState: "inactive", startup: "disabled" },
      { unit: "example.service", activeState: "failed", startup: "static" },
    ]);
    expect(parseServiceList(list, "").rows[0]?.startup).toBeNull();
  });
  it("leaves out escaped names without calling the list incomplete", () => {
    const result = parseServiceList(`${list}\nsystemd-fsck@dev-disk-by\\x2duuid-1.service loaded active exited Check`, files);
    expect(result.partial).toBe(false);
    expect(result.rows).toHaveLength(3);
  });
  it("bounds rows, recognizes malformed and duplicate rows", () => {
    const result = parseServiceList(`${list}\n${list}\nmalformed\n` + Array.from({ length: 2050 }, (_, i) => `test-${i}.service loaded inactive dead Test`).join("\n"), files);
    expect(result.rows).toHaveLength(2000);
    expect(result.partial).toBe(true);
  });
  it("extracts canonical detail and timestamps without environment or command paths", () => {
    const parsed = parseServiceProperties(props({ Environment: "SECRET=private", ExecStart: "/secret" }));
    expect(parsed).toMatchObject({ unit: "cups.service", mainPid: 1452, activeSince: "2026-12-26T21:42:00.000Z", canStart: true, canStop: true });
    expect(JSON.stringify(parsed)).not.toContain("SECRET");
    expect(parseServiceProperties(props({ MainPID: "0", ActiveState: "failed" }))).toMatchObject({ mainPid: null, activeSince: null });
    expect(parseServiceProperties(props() + "\n" + props())).toBeNull();
  });
  it("bounds journal messages, excludes metadata, marks malformed and binary messages", () => {
    const noisy = JSON.stringify({ MESSAGE: "bad\u001b[31m\u202e" + "x".repeat(2100), __REALTIME_TIMESTAMP: "1798321320000000" });
    const parsed = parseServiceJournal([logEntry, noisy, "{bad", JSON.stringify({ MESSAGE: [1, 2] })].join("\n"));
    expect(parsed.status).toBe("partial");
    expect(parsed.entries).toHaveLength(2);
    expect(parsed.entries[1]?.message.length).toBeLessThanOrEqual(2000);
    expect(parsed.entries[1]?.message).not.toContain("\u001b");
    expect(JSON.stringify(parsed)).not.toContain("private-machine");
    expect(JSON.stringify(parsed)).not.toContain("secret-id");
    expect(parseServiceJournal(Array(60).fill(logEntry).join("\n")).entries).toHaveLength(50);
  });
});

describe("host services", () => {
  beforeEach(() => {
    vi.spyOn(process, "platform", "get").mockReturnValue("linux");
    f.demo = false; f.container = false; f.allowed = "";
    f.run.mockReset().mockImplementation(async (binary: string, args: string[]) => {
      if (binary === "journalctl") return output(logEntry);
      if (args[0] === "list-units") return output(list);
      if (args[0] === "list-unit-files") return output(files);
      if (args[0] === "show") return output(props());
      return output();
    });
  });
  it("uses bounded fixed list queries and is read-only by default", async () => {
    const result = await getHostServices();
    expect(result.status).toBe("available");
    expect(result.services.every((row) => row.management === "read-only")).toBe(true);
    expect(f.run).toHaveBeenCalledWith("systemctl", ["list-units", "--type=service", "--all", "--plain", "--full", "--no-legend", "--no-pager", "--no-ask-password"], expect.objectContaining({ timeoutMs: 8000, maxBuffer: 524288, env: expect.objectContaining({ LC_ALL: "C", TZ: "UTC" }) }));
    expect((await getHostService("cups.service")).allowedActions).toEqual([]);
    await expect(performHostServiceAction(request())).rejects.toMatchObject({ code: "service_protected" });
    expect(f.run.mock.calls.some(([, args]) => args[0] === "restart")).toBe(false);
  });
  it("returns unavailable and never queries the host in demo and containers", async () => {
    f.demo = true;
    expect(await getHostServices()).toMatchObject({ reason: "demo", services: [] });
    await expect(getHostService("cups.service")).rejects.toMatchObject({ statusCode: 503 });
    await expect(getHostServiceLogs("cups.service")).rejects.toMatchObject({ statusCode: 503 });
    f.demo = false; f.container = true;
    expect(await getHostServices()).toMatchObject({ reason: "container", services: [] });
    f.allowed = "cups.service";
    await expect(performHostServiceAction(request())).rejects.toMatchObject({ statusCode: 503 });
    expect(f.run).not.toHaveBeenCalled();
  });
  it("distinguishes list failures from partial startup data", async () => {
    f.run.mockRejectedValueOnce(new Error("private host failure"));
    expect(await getHostServices()).toMatchObject({ status: "unavailable", reason: "systemd_unavailable" });
    f.run.mockResolvedValueOnce(output(list)).mockRejectedValueOnce(new Error("no unit files"));
    expect(await getHostServices()).toMatchObject({ status: "partial", services: expect.arrayContaining([expect.objectContaining({ startup: null })]) });
  });
  it("coalesces inventory requests", async () => {
    await Promise.all([getHostServices(), getHostServices(), getHostServices()]);
    expect(f.run).toHaveBeenCalledTimes(2);
    await getHostServices();
    expect(f.run).toHaveBeenCalledTimes(4);
  });
  it("rejects injected unit names before commands", async () => {
    await expect(getHostService("*.service")).rejects.toMatchObject({ code: "invalid_service" });
    await expect(getHostServiceLogs("--all")).rejects.toMatchObject({ code: "invalid_service" });
    await expect(performHostServiceAction(request("stop", "foo.service;reboot"))).rejects.toMatchObject({ code: "invalid_service" });
    expect(f.run).not.toHaveBeenCalled();
  });
  it("protects infrastructure even when explicitly listed", async () => {
    f.allowed = "docker.service, tailscaled.service, ssh.service, home-server.service, postgresql@16-main.service";
    for (const unit of f.allowed.split(", ").filter(Boolean)) {
      await expect(performHostServiceAction(request("stop", unit))).rejects.toMatchObject({ code: "service_protected" });
    }
    expect(f.run).not.toHaveBeenCalled();
  });
  it("rejects alias substitution and protected aliases", async () => {
    f.allowed = "cups.service";
    f.run.mockResolvedValueOnce(output(props({ Id: "docker.service", Names: "docker.service cups.service" })));
    await expect(performHostServiceAction(request())).rejects.toMatchObject({ code: "service_not_found" });
    f.run.mockResolvedValueOnce(output(props({ Names: "cups.service ssh.service" })));
    expect((await getHostService("cups.service")).allowedActions).toEqual([]);
    f.run.mockResolvedValueOnce(output(props({ Names: "cups.service tailscaled.service" })));
    await expect(performHostServiceAction(request())).rejects.toMatchObject({ code: "service_action_not_allowed" });
    expect(f.run.mock.calls.every(([, args]) => args[0] === "show")).toBe(true);
  });
  it.each([
    { LoadState: "masked" }, { UnitFileState: "masked" }, { RefuseManualStop: "yes" },
    { CanStop: "no" }, { ActiveState: "activating" }, { Names: "" }, { UnitFileState: "bad" },
  ])("rejects restart with unsafe or unknown properties %j", async (patch) => {
    f.allowed = "cups.service";
    f.run.mockResolvedValueOnce(output(props(patch as Record<string, string>)));
    await expect(performHostServiceAction(request())).rejects.toMatchObject({ code: "service_action_not_allowed" });
    expect(f.run).toHaveBeenCalledTimes(1);
  });
  it("rechecks a permitted unit and runs only the confirmed action", async () => {
    f.allowed = "cups.service";
    expect((await getHostService("cups.service")).allowedActions).toEqual(["restart", "stop"]);
    await expect(performHostServiceAction(request())).resolves.toEqual({ accepted: true });
    expect(f.run).toHaveBeenLastCalledWith("systemctl", ["restart", "--no-pager", "--no-ask-password", "--job-mode=fail", "--", "cups.service"], expect.objectContaining({ timeoutMs: 30000, maxBuffer: 65536 }));
    f.run.mockResolvedValueOnce(output(props({ ActiveState: "inactive", SubState: "dead", MainPID: "0" })));
    expect((await getHostService("cups.service")).allowedActions).toEqual(["start"]);
  });
  it("rejects unconfirmed and unsupported operations", async () => {
    f.allowed = "cups.service";
    await expect(performHostServiceAction({ ...request(), confirmed: false } as unknown as HostServiceActionRequest)).rejects.toMatchObject({ code: "invalid_action" });
    await expect(performHostServiceAction({ ...request(), action: "enable" } as unknown as HostServiceActionRequest)).rejects.toMatchObject({ code: "invalid_action" });
    expect(f.run).not.toHaveBeenCalled();
  });
  it("only permits one mutation in flight; releases after failure", async () => {
    f.allowed = "cups.service";
    let release!: (value: ReturnType<typeof output>) => void;
    f.run.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    const first = performHostServiceAction(request());
    await expect(performHostServiceAction(request("stop"))).rejects.toMatchObject({ code: "services_busy" });
    release(output(props()));
    await expect(first).resolves.toEqual({ accepted: true });
    f.run.mockResolvedValueOnce(output(props())).mockRejectedValueOnce(new Error("private command output"));
    await expect(performHostServiceAction(request())).rejects.toMatchObject({ code: "service_action_failed" });
    await expect(performHostServiceAction(request())).resolves.toEqual({ accepted: true });
  });
  it("retrieves bounded exact-unit journal logs and distinguishes permission warnings", async () => {
    const logs = await getHostServiceLogs("cups.service");
    expect(logs).toMatchObject({ status: "available", entries: [{ message: "Started CUPS Scheduler" }], limit: 50 });
    expect(f.run).toHaveBeenLastCalledWith("journalctl", ["--system", "--no-pager", "--output=json", "--output-fields=MESSAGE,__REALTIME_TIMESTAMP", "--lines=50", "--unit", "cups.service"], expect.objectContaining({ timeoutMs: 8000 }));
    f.run.mockResolvedValueOnce(output(props())).mockResolvedValueOnce(output("", "Permission denied"));
    expect(await getHostServiceLogs("cups.service")).toMatchObject({ status: "unavailable", entries: [] });
  });
});
