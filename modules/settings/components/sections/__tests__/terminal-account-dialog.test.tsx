/* @vitest-environment jsdom */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TerminalAccountDialog } from "@/modules/settings/components/sections/terminal-account-dialog";

const state = {
  available: true,
  reason: null,
  account: "ahmed",
  accounts: [
    { name: "root", root: true },
    { name: "ahmed", root: false },
    { name: "zoe", root: false },
  ],
  needsCode: true,
};

function setup() {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ data: state }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  const onSaved = vi.fn();
  render(<TerminalAccountDialog state={state} onOpenChange={() => undefined} onSaved={onSaved} />);
  const body = () => JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
  return { fetchMock, onSaved, body };
}

describe("TerminalAccountDialog", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("saves another normal account straight away", async () => {
    const { fetchMock, body } = setup();
    fireEvent.click(screen.getByLabelText(/^zoe/));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(body()).toEqual({ account: "zoe" });
  });

  it("asks for the password and the 2FA code before root", async () => {
    const { fetchMock, body } = setup();
    fireEvent.click(screen.getByLabelText(/^root/));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(fetchMock).not.toHaveBeenCalled();

    const useRoot = screen.getByRole("button", { name: "Use root" }) as HTMLButtonElement;
    expect(useRoot.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "secret" } });
    fireEvent.change(screen.getByLabelText("Code from your authenticator app"), { target: { value: "123456" } });
    fireEvent.click(useRoot);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(body()).toEqual({ account: "root", password: "secret", code: "123456" });
  });
});
