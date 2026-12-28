/* @vitest-environment jsdom */

import { fireEvent, render as renderComponent, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RemoteAccessStatus } from "@/lib/shared/contracts/remote-access";
import { REMOTE_ACCESS_KEY } from "@/modules/settings/hooks/useRemoteAccess";
import { createTestQueryClient, createWrapper } from "@/test/query-client-wrapper";
import { HomeioMeAccount, HomeioMeOffer } from "../homeio-me-card";

const DAY = 86_400_000;

const PRICE = "0.99 € a month for life";
const status = (over: Partial<RemoteAccessStatus>): RemoteAccessStatus => ({
  enabled: false, name: null, domain: null, connected: false, error: null, apps: [], account: null, released: null, price: PRICE, ...over,
});

function show(ui: ReactElement, over: Partial<RemoteAccessStatus>) {
  const client = createTestQueryClient();
  client.setQueryData(REMOTE_ACCESS_KEY, status(over));
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: status(over) })));
  return renderComponent(ui, { wrapper: createWrapper(client) });
}

describe("HomeioMeOffer", () => {
  afterEach(() => vi.unstubAllGlobals());

  const soon = Date.now() + 13 * DAY - 60_000;
  const trial = { email: "a@b.co", plan: null, status: "trial" as const, trialEnds: soon, accessUntil: soon, nameKeptUntil: soon + 30 * DAY };
  const on = { enabled: true, name: "ahmed", domain: "ahmed.homeio.me" };

  it("offers the free trial with the perks and the price from the relay", () => {
    const start = vi.fn();
    show(<HomeioMeOffer onStart={start} />, {});
    expect(screen.getByRole("heading", { name: "Open your server from anywhere" })).toBeTruthy();
    expect(screen.getAllByRole("listitem")).toHaveLength(4);
    expect(screen.getByText(`Then ${PRICE}`)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Start free trial" }));
    expect(start).toHaveBeenCalledOnce();
  });

  it("counts the trial down and leads to the plans", () => {
    show(<HomeioMeOffer onStart={vi.fn()} />, { ...on, account: trial });
    expect(screen.getByRole("heading", { name: "13 days left" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Choose a plan" }).getAttribute("href")).toBe("https://homeio.me/account");
  });

  it("gives the year of a trial that ends in more than a few months", () => {
    const far = Date.now() + 367 * DAY;
    show(<HomeioMeOffer onStart={vi.fn()} />, { ...on, account: { ...trial, accessUntil: far } });
    expect(screen.getByText(new RegExp(`^After .* ${new Date(far).getFullYear()}, your server`))).toBeTruthy();
  });

  it("goes back to the address when the account has none yet", () => {
    const start = vi.fn();
    show(<HomeioMeOffer onStart={start} />, { account: trial });
    fireEvent.click(screen.getByRole("button", { name: "Choose your address" }));
    expect(start).toHaveBeenCalledOnce();
  });

  it("says what comes back once the trial ended, with no price it does not know", () => {
    show(<HomeioMeOffer onStart={vi.fn()} />, { ...on, price: "a paid plan", account: { ...trial, status: "expired" } });
    expect(screen.getByRole("heading", { name: "Remote access is paused" })).toBeTruthy();
    expect(screen.getByText(/ahmed\.homeio\.me is kept for you until/)).toBeTruthy();
    expect(screen.queryByText("a paid plan")).toBeNull();
  });

  it("stops selling once the plan is paid: only the account card is left", () => {
    const paid = { ...on, account: { ...trial, status: "active" as const, plan: "founder" as const, accessUntil: Date.UTC(2027, 1, 10, 12) } };
    show(<><HomeioMeOffer onStart={vi.fn()} /><HomeioMeAccount /></>, paid);
    expect(screen.queryByText("Your own address")).toBeNull();
    expect(screen.getByText("Founder · renews on 10 February 2027")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Manage" })).toBeTruthy();
  });

  it("leaves a beta address claimed before accounts alone", () => {
    const { container } = show(<><HomeioMeOffer onStart={vi.fn()} /><HomeioMeAccount /></>, on);
    expect(container.textContent).toBe("");
  });
});
