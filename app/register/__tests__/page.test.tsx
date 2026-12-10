import { describe, expect, it, vi } from "vitest";

const { mockReadProps } = vi.hoisted(() => ({ mockReadProps: vi.fn() }));

vi.mock("@/lib/server/modules/onboarding/first-run-page", () => ({
  readFirstRunPageProps: mockReadProps,
}));

import RegisterPage from "@/app/register/page";
import { FirstRun } from "@/modules/onboarding/components/first-run/first-run";

describe("RegisterPage", () => {
  it("starts the first run from the intro with what the server read", async () => {
    // The signed-out client can't read the stored wallpaper, so it comes from here.
    const props = { hostname: "homeio", version: "2.0.33", wallpaper: "/images/14.jpg", telemetryNote: "No stats." };
    mockReadProps.mockResolvedValueOnce(props);

    const element = await RegisterPage();

    expect(element.type).toBe(FirstRun);
    expect(element.props).toEqual(props);
    expect(element.props).not.toHaveProperty("resume");
  });
});
