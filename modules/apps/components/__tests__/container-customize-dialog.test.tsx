/* @vitest-environment jsdom */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const { mutateAsync } = vi.hoisted(() => ({ mutateAsync: vi.fn(async (value: unknown) => value) }));

vi.mock("@/modules/apps/hooks/useContainerCustomization", () => ({
  useContainerCustomization: () => ({ mutateAsync, isPending: false, error: null }),
}));

import { ContainerCustomizeDialog } from "@/modules/apps/components/container-customize-dialog";

function renderDialog() {
  const onOpenChange = vi.fn();
  render(
    <ContainerCustomizeDialog
      containerName="portainer"
      current={{ displayName: null, iconUrl: null, dashboardUrl: null }}
      open
      onOpenChange={onOpenChange}
    />,
  );
  return onOpenChange;
}

describe("ContainerCustomizeDialog", () => {
  it("saves trimmed values and empty fields as null", async () => {
    const onOpenChange = renderDialog();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "  Portainer " } });
    fireEvent.change(screen.getByLabelText("Opens at"), { target: { value: "https://homeio.local:9443" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(mutateAsync).toHaveBeenLastCalledWith({ displayName: "Portainer", iconUrl: null, dashboardUrl: "https://homeio.local:9443" });
  });

  it("refuses an address that is not http or https", () => {
    renderDialog();
    fireEvent.change(screen.getByLabelText("Opens at"), { target: { value: "javascript:alert(1)" } });

    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("Reset clears all three", async () => {
    renderDialog();
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));

    await waitFor(() =>
      expect(mutateAsync).toHaveBeenLastCalledWith({ displayName: null, iconUrl: null, dashboardUrl: null }),
    );
  });
});
