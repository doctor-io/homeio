import { describe, expect, it, vi } from "vitest";
import { HA_CHUNK_BYTES, ReplicationBudget } from "../resource-budget";

describe("HA replication resource budget", () => {
  it("allows one operation and one bounded chunk in flight, without queuing", async () => {
    const budget = new ReplicationBudget();
    const controller = new AbortController();
    const capacity = vi.fn(async () => {});
    let release!: () => void;
    let entered!: () => void;
    const running = new Promise<void>(resolve => { entered = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    const operation = budget.run(controller.signal, capacity, async gate => {
      await expect(gate.chunk(HA_CHUNK_BYTES + 1, async () => {})).rejects.toMatchObject({ code: "invalid" });
      const first = gate.chunk(1, async () => { entered(); await held; });
      await expect(gate.chunk(1, async () => {})).rejects.toMatchObject({ code: "busy" });
      await first;
    });
    await running;
    await expect(budget.run(controller.signal, capacity, async () => {})).rejects.toMatchObject({ code: "busy" });
    release();
    await operation;
    expect(capacity).toHaveBeenCalledTimes(1);
    await expect(budget.run(controller.signal, capacity, async () => "ready")).resolves.toBe("ready");
  });

  it("paces the next chunk and cancels a pending wait", async () => {
    const budget = new ReplicationBudget(64 * 1024);
    const controller = new AbortController();
    const second = vi.fn(async () => {});
    const operation = budget.run(controller.signal, async () => {}, async gate => {
      await gate.chunk(HA_CHUNK_BYTES, async () => {});
      setTimeout(() => controller.abort(), 10);
      await gate.chunk(1, second);
    });
    await expect(operation).rejects.toMatchObject({ name: "AbortError" });
    expect(second).not.toHaveBeenCalled();
  });

  it("rechecks capacity before more than 16 MiB and cannot continue after a failed check", async () => {
    const budget = new ReplicationBudget(128 * 1024 * 1024);
    const check = vi.fn(async () => {});
    check.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("capacity"));
    const work = vi.fn(async () => {});
    await expect(budget.run(new AbortController().signal, check, async gate => {
      for (let i = 0; i < 64; i++) await gate.chunk(HA_CHUNK_BYTES, work);
      await expect(gate.chunk(1, work)).rejects.toThrow("capacity");
      await expect(gate.chunk(1, work)).rejects.toMatchObject({ code: "conflict" });
    })).rejects.toMatchObject({ code: "conflict" });
    expect(work).toHaveBeenCalledTimes(64);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("keeps the operation gate held until a discarded chunk actually settles", async () => {
    const budget = new ReplicationBudget();
    const controller = new AbortController();
    let release!: () => void;
    let entered!: () => void;
    const running = new Promise<void>(resolve => { entered = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    const capacity = async () => {};
    const operation = budget.run(controller.signal, capacity, async gate => {
      void gate.chunk(1, async signal => {
        entered();
        await held;
        signal.throwIfAborted();
      });
      await running;
    });
    const rejected = expect(operation).rejects.toMatchObject({ code: "conflict" });
    await running;
    await expect(budget.run(controller.signal, capacity, async () => {})).rejects.toMatchObject({ code: "busy" });
    release();
    await rejected;
    await expect(budget.run(controller.signal, capacity, async () => "ready")).resolves.toBe("ready");
  });

  it("does not let retained gates start work after completion", async () => {
    const budget = new ReplicationBudget();
    const work = vi.fn(async () => {});
    const gate = await budget.run(new AbortController().signal, async () => {}, async active => active);
    await expect(gate.chunk(1, work)).rejects.toMatchObject({ code: "conflict" });
    expect(work).not.toHaveBeenCalled();
  });
});
