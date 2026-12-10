/* @vitest-environment jsdom */

import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const { mockReadAppearanceSettings, mockFindSoleUsername, signInProps } = vi.hoisted(() => ({
  mockReadAppearanceSettings: vi.fn(),
  mockFindSoleUsername: vi.fn(),
  signInProps: vi.fn(),
}));

vi.mock("@/lib/server/modules/settings/appearance-repository", () => ({
  readAppearanceSettings: mockReadAppearanceSettings,
}));

vi.mock("@/lib/server/modules/auth/repository", () => ({
  findSoleUsername: mockFindSoleUsername,
}));

vi.mock("@/modules/shell/components/sign-in-screen", () => ({
  SignInScreen: (props: unknown) => {
    signInProps(props);
    return <div>SignInScreenStub</div>;
  },
}));

import LoginPage from "@/app/login/page";

describe("LoginPage", () => {
  it("passes the stored wallpaper, not the one the signed-out client would read", async () => {
    // The client hook answers with the default on /login: its fetch has no
    // session. The page reads the setting on the server instead.
    mockReadAppearanceSettings.mockResolvedValueOnce({ wallpaper: "/images/12.jpg" });
    mockFindSoleUsername.mockResolvedValueOnce("ahmed");

    render(await LoginPage());

    expect(signInProps).toHaveBeenLastCalledWith(
      expect.objectContaining({ mode: "login", wallpaper: "/images/12.jpg", username: "ahmed" }),
    );
  });

  it("asks for a username when the server has several accounts", async () => {
    mockReadAppearanceSettings.mockResolvedValueOnce({ wallpaper: "/images/12.jpg" });
    mockFindSoleUsername.mockResolvedValueOnce(null);

    render(await LoginPage());

    expect(signInProps).toHaveBeenLastCalledWith(expect.objectContaining({ username: null }));
  });
});
