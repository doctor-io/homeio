/* @vitest-environment jsdom */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SignInScreen } from "@/modules/shell/components/sign-in-screen";

const replaceMock = vi.fn();
const refreshMock = vi.fn();
const startAuthentication = vi.hoisted(() => vi.fn());
vi.mock("@simplewebauthn/browser", () => ({ startAuthentication }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: replaceMock, refresh: refreshMock }),
  useSearchParams: () => ({ get: (key: string) => (key === "next" ? "/" : null) }),
}));

function jsonResponse(status: number, body: unknown) {
  return { ok: status < 400, status, headers: new Headers(), json: async () => body };
}

describe("SignInScreen", () => {
  beforeEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    replaceMock.mockReset();
    refreshMock.mockReset();
  });

  it("asks only for the password when the server has one account", () => {
    render(<SignInScreen mode="login" wallpaper="/images/1.jpg" username="ahmed" />);

    expect(screen.getByText("Ahmed")).toBeTruthy();
    expect(screen.queryByPlaceholderText("Username")).toBeNull();
    expect(screen.getByPlaceholderText("Password")).toBeTruthy();
  });

  it("asks who is signing in when the account is not known", () => {
    render(<SignInScreen mode="login" wallpaper="/images/1.jpg" username={null} />);

    expect(screen.getByPlaceholderText("Username")).toBeTruthy();
  });

  it("toggles password visibility from the eye button", () => {
    render(<SignInScreen mode="login" wallpaper="/images/1.jpg" username="ahmed" />);

    const input = screen.getByPlaceholderText("Password") as HTMLInputElement;
    expect(input.type).toBe("password");
    fireEvent.click(screen.getByRole("button", { name: "Show password" }));
    expect(input.type).toBe("text");
    fireEvent.click(screen.getByRole("button", { name: "Hide password" }));
    expect(input.type).toBe("password");
  });

  it("signs in the sole account and shows a retry countdown after a wrong password", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(401, { error: "Invalid username or password" }));
    vi.stubGlobal("fetch", fetchMock);

    render(<SignInScreen mode="login" wallpaper="/images/1.jpg" username="ahmed" />);
    fireEvent.change(screen.getByPlaceholderText("Password"), { target: { value: "wrong" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await act(async () => {
      await Promise.resolve();
    });

    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ username: "ahmed", password: "wrong" });
    expect(screen.getByText("Invalid username or password. Try again in 3s.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Try again in 3s" }) as HTMLButtonElement).disabled).toBe(true);

    for (let second = 0; second < 3; second += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
    }
    expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
  });

  it("moves to the two-factor step and signs in on the sixth digit", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(200, { data: { requiresTotp: true, partialAuthToken: "pat" } }))
      .mockResolvedValueOnce(jsonResponse(200, { data: {} }));
    vi.stubGlobal("fetch", fetchMock);

    render(<SignInScreen mode="login" wallpaper="/images/1.jpg" username="ahmed" />);
    fireEvent.change(screen.getByPlaceholderText("Password"), { target: { value: "right" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    const codeInput = await screen.findByLabelText("Two-factor code", { selector: "input" });
    fireEvent.change(codeInput, { target: { value: "123456" } });

    await waitFor(() => expect(replaceMock).toHaveBeenCalledWith("/"));
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ partialAuthToken: "pat", code: "123456" });
  });

  it("uses the registered passkey instead of typing an authenticator code", async () => {
    vi.stubGlobal("isSecureContext", true);
    vi.stubGlobal("PublicKeyCredential", class {});
    startAuthentication.mockResolvedValueOnce({ id: "assertion" });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(200, { data: { requiresTotp: true, partialAuthToken: "pat", passkeyAvailable: true } }))
      .mockResolvedValueOnce(jsonResponse(200, { data: { challenge: "challenge" } }))
      .mockResolvedValueOnce(jsonResponse(200, { data: {} }));
    vi.stubGlobal("fetch", fetchMock);
    render(<SignInScreen mode="login" wallpaper="/images/1.jpg" username="ahmed" />);
    fireEvent.change(screen.getByPlaceholderText("Password"), { target: { value: "right" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    fireEvent.click(await screen.findByRole("button", { name: /Use a passkey/ }));
    await waitFor(() => expect(replaceMock).toHaveBeenCalledWith("/"));
    expect(startAuthentication).toHaveBeenCalledWith({ optionsJSON: { challenge: "challenge" } });
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ action: "passkey-options", partialAuthToken: "pat" });
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toEqual({ action: "passkey-verify", partialAuthToken: "pat", response: { id: "assertion" } });
  });

  it("keeps authenticator fallback usable when a passkey ceremony is cancelled", async () => {
    vi.stubGlobal("isSecureContext", true);
    vi.stubGlobal("PublicKeyCredential", class {});
    startAuthentication.mockRejectedValueOnce(new Error("Passkey prompt cancelled"));
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(200, { data: { requiresTotp: true, partialAuthToken: "pat", passkeyAvailable: true } }))
      .mockResolvedValueOnce(jsonResponse(200, { data: { challenge: "challenge" } }))
      .mockResolvedValueOnce(jsonResponse(200, { data: {} }));
    vi.stubGlobal("fetch", fetchMock);
    render(<SignInScreen mode="login" wallpaper="/images/1.jpg" username="ahmed" />);
    fireEvent.change(screen.getByPlaceholderText("Password"), { target: { value: "right" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    fireEvent.click(await screen.findByRole("button", { name: /Use a passkey/ }));
    expect(await screen.findByText("Passkey prompt cancelled")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Two-factor code", { selector: "input" }), { target: { value: "123456" } });
    await waitFor(() => expect(replaceMock).toHaveBeenCalledWith("/"));
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toEqual({ partialAuthToken: "pat", code: "123456" });
  });

  it("unlocks with the password, then hands back to the desktop", async () => {
    const onUnlock = vi.fn(async () => undefined);
    const onUnlocked = vi.fn();

    render(
      <SignInScreen
        mode="unlock"
        wallpaper="/images/1.jpg"
        username="admin"
        onUnlock={onUnlock}
        onUnlocked={onUnlocked}
        onSignOut={vi.fn(async () => undefined)}
      />,
    );

    fireEvent.change(screen.getByPlaceholderText("Password"), { target: { value: "StrongPass123" } });
    fireEvent.click(screen.getByRole("button", { name: "Unlock" }));

    await waitFor(() => expect(onUnlock).toHaveBeenCalledWith("StrongPass123"));
    await waitFor(() => expect(onUnlocked).toHaveBeenCalled());
  });

  it("shows why an unlock failed", async () => {
    render(
      <SignInScreen
        mode="unlock"
        wallpaper="/images/1.jpg"
        username="admin"
        onUnlock={vi.fn(async () => {
          throw new Error("Invalid password");
        })}
        onUnlocked={vi.fn()}
        onSignOut={vi.fn(async () => undefined)}
      />,
    );

    fireEvent.change(screen.getByPlaceholderText("Password"), { target: { value: "bad" } });
    fireEvent.click(screen.getByRole("button", { name: "Unlock" }));

    expect(await screen.findByText("Invalid password")).toBeTruthy();
  });
});
