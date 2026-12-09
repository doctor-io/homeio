/* @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProcessInfo, ProcessListResponse } from "@/lib/shared/contracts/processes";
import {
  DesktopProcessesPanel,
  MobileProcessesPage,
  MobileTopProcesses,
} from "@/modules/system/components/process-list";

afterEach(cleanup);

function proc(pid: number, overrides: Partial<ProcessInfo> = {}): ProcessInfo {
  return {
    pid,
    ppid: 1,
    name: `p${pid}`,
    command: `/usr/bin/p${pid} --serve`,
    user: "root",
    state: "S",
    threads: 2,
    cpuPercent: 0,
    memoryBytes: 1024 ** 2,
    memoryPercent: 1,
    containerId: null,
    kernelThread: false,
    ...overrides,
  };
}

const data: ProcessListResponse = {
  available: true,
  unavailableReason: null,
  inContainer: false,
  sampledAt: "2026-12-09T12:00:00.000Z",
  cpuCount: 4,
  memoryTotalBytes: 8 * 1024 ** 3,
  totals: { processes: 4, running: 1, threads: 8, cpuPercent: 31, memoryBytes: 600 * 1024 ** 2 },
  processes: [
    proc(10, { name: "postgres", cpuPercent: 20, memoryBytes: 300 * 1024 ** 2, containerId: "c1", state: "R" }),
    proc(11, { name: "node", cpuPercent: 8, memoryBytes: 500 * 1024 ** 2 }),
    proc(12, { name: "sshd", cpuPercent: 0.5 }),
    proc(13, { name: "kworker/0:1", cpuPercent: 2.5, kernelThread: true, command: "" }),
  ],
};
const state = { data, isLoading: false, error: null };
const containers = { names: new Map([["c1", "immich_postgres"]]), logos: new Map<string, string | null>() };

function bodyNames() {
  return within(screen.getAllByRole("rowgroup")[1]!)
    .getAllByRole("row")
    .map((row) => row.querySelector("td p span")?.textContent);
}

describe("DesktopProcessesPanel", () => {
  it("lists processes busiest first, hides kernel threads, and sorts by a header", () => {
    render(<DesktopProcessesPanel state={state} query="" containers={containers} />);

    expect(bodyNames()).toEqual(["postgres", "node", "sshd"]);
    expect(screen.getByText("immich_postgres")).toBeTruthy();
    expect(screen.getByText("31.0%")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Memory/ }));
    expect(bodyNames()).toEqual(["node", "postgres", "sshd"]);
    expect(screen.getByRole("columnheader", { name: /Memory/ }).getAttribute("aria-sort")).toBe("descending");

    fireEvent.click(screen.getByRole("button", { name: /Memory/ }));
    expect(screen.getByRole("columnheader", { name: /Memory/ }).getAttribute("aria-sort")).toBe("ascending");

    fireEvent.click(screen.getByRole("button", { name: /State/ }));
    expect(bodyNames()[0]).toBe("postgres");
    expect(screen.getByRole("columnheader", { name: /State/ }).getAttribute("aria-sort")).toBe("ascending");

    fireEvent.click(screen.getByRole("checkbox", { name: "Show kernel threads" }));
    expect(bodyNames()).toContain("kworker/0:1");
  });

  it("filters by the search and finds a process by its app's container", () => {
    render(<DesktopProcessesPanel state={state} query="immich" containers={containers} />);
    expect(bodyNames()).toEqual(["postgres"]);
  });

  it("says why the list is missing", () => {
    render(
      <DesktopProcessesPanel
        state={{ data: { ...data, available: false, unavailableReason: "The process list needs Linux." }, isLoading: false, error: null }}
        query=""
        containers={containers}
      />,
    );
    expect(screen.getByText("The process list needs Linux.")).toBeTruthy();
  });
});

describe("mobile process views", () => {
  it("shows the top processes and opens the full list", () => {
    const onOpenAll = vi.fn();
    render(<MobileTopProcesses state={state} containers={containers} onOpenAll={onOpenAll} />);

    expect(screen.getAllByRole("listitem").map((li) => li.querySelector("span span")?.textContent)).toEqual(["postgres", "node", "sshd"]);
    fireEvent.click(screen.getByRole("radio", { name: "Memory" }));
    expect(screen.getAllByRole("listitem")[0]!.textContent).toContain("node");

    const cpu = screen.getByRole("radio", { name: "CPU" });
    expect(cpu.getAttribute("tabindex")).toBe("-1");
    fireEvent.keyDown(screen.getByRole("radio", { name: "Memory" }), { key: "ArrowRight" });
    expect(cpu.getAttribute("aria-checked")).toBe("true");
    expect(cpu.getAttribute("tabindex")).toBe("0");
    expect(document.activeElement).toBe(cpu);

    fireEvent.click(screen.getByRole("button", { name: /All processes/ }));
    expect(onOpenAll).toHaveBeenCalled();
  });

  it("searches, and expands a row into its details", () => {
    render(<MobileProcessesPage state={state} containers={containers} />);

    fireEvent.change(screen.getByRole("searchbox", { name: "Search processes" }), { target: { value: "node" } });
    const row = screen.getByRole("button", { name: /node/ });
    expect(row.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(row);
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("/usr/bin/p11 --serve")).toBeTruthy();
    expect(screen.getByText("Parent PID")).toBeTruthy();
  });
});
