import { describe, expect, it } from "vitest";
import { planSummary } from "../users-section";

const DAY = 86_400_000;
const now = Date.UTC(2026, 10, 30);
const base = { email: "a@b.co", plan: null, trialEnds: now + 23 * DAY, accessUntil: now + 23 * DAY, nameKeptUntil: now + 53 * DAY };

describe("planSummary", () => {
  it("counts the trial days left", () => {
    expect(planSummary({ ...base, status: "trial" }, "homeai.homeio.me", now)).toEqual({ chip: "Free trial", tone: "info", hint: "23 days left · ends 23 December" });
  });

  it("names the paid plan and its renewal", () => {
    const paid = planSummary({ ...base, status: "active", plan: "yearly", accessUntil: Date.UTC(2027, 10, 30) }, null, now);
    expect(paid).toEqual({ chip: "Premium", tone: "ok", hint: "Yearly · renews on 30 November 2027" });
  });

  it("says how long the name is kept once paused", () => {
    expect(planSummary({ ...base, status: "expired" }, "homeai.homeio.me", now).hint).toBe("Trial ended 23 December · homeai.homeio.me kept until 22 January");
  });
});
