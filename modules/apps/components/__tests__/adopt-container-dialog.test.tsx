/* @vitest-environment jsdom */

import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UnmanagedContainerDetails } from "@/lib/shared/contracts/docker";

const state = vi.hoisted(() => ({
  details: null as UnmanagedContainerDetails | null,
  operation: null as { status: string; currentStep: string; errorMessage: string | null } | null,
  adoptData: null as { appId: string; operationId: string } | null,
}));

vi.mock("@/modules/apps/hooks/useUnmanagedContainers", () => ({
  useContainerDetails: () => ({ data: state.details, isLoading: false, error: null }),
  useAdoptContainer: () => ({ mutate: vi.fn(), isPending: false, error: null, data: state.adoptData }),
}));
vi.mock("@/modules/apps/hooks/useStoreOperation", () => ({
  useStoreOperation: () => ({ operation: state.operation }),
}));

import { AdoptContainerDialog } from "@/modules/apps/components/adopt-container-dialog";

const details: UnmanagedContainerDetails = {
  name: "portainer",
  image: "portainer/portainer-ce:2.21.4",
  imageSizeBytes: 291_000_000,
  imageUsedElsewhere: false,
  ports: ["9443 → 9443", "8000 → 8000"],
  mounts: [
    { kind: "volume", source: "portainer_data", target: "/data", readOnly: false, sizeBytes: 1 },
    { kind: "bind", source: "/var/run/docker.sock", target: "/var/run/docker.sock", readOnly: false, sizeBytes: null },
  ],
  restart: "unless-stopped",
  envCount: 2,
  composeWorkingDir: "/opt/portainer",
  projectContainers: ["portainer"],
};

const renderDialog = () =>
  render(<AdoptContainerDialog containerName="portainer" displayName="Portainer" iconUrl={null} open onOpenChange={() => undefined} />);

describe("AdoptContainerDialog", () => {
  beforeEach(() => {
    state.details = details;
    state.operation = null;
    state.adoptData = null;
  });

  it("shows what Homeio found before taking over", () => {
    renderDialog();
    expect(screen.getByRole("heading", { name: "Let Homeio manage Portainer" })).toBeTruthy();
    expect(screen.getByText("portainer/portainer-ce:2.21.4")).toBeTruthy();
    expect(screen.getByText("9443 → 9443")).toBeTruthy();
    expect(screen.getByText("volume portainer_data → /data")).toBeTruthy();
    expect(screen.getByText("/var/run/docker.sock → /var/run/docker.sock")).toBeTruthy();
    expect(screen.getByText("restart unless-stopped")).toBeTruthy();
    expect(screen.getByText("2 environment values")).toBeTruthy();
    expect(screen.getByText("docker compose · /opt/portainer")).toBeTruthy();
    expect(screen.queryByText("Containers")).toBeNull();
    expect(screen.getByText(/fight over port 9443/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Manage with Homeio" })).toBeTruthy();
  });

  it("lists the project's containers and hides the compose warning for docker run", () => {
    state.details = { ...details, composeWorkingDir: null, projectContainers: ["portainer", "portainer_agent"] };
    renderDialog();
    expect(screen.getByText("Containers")).toBeTruthy();
    expect(screen.getByText("portainer_agent")).toBeTruthy();
    expect(screen.getByText("docker run")).toBeTruthy();
    expect(screen.queryByText(/fight over port/)).toBeNull();
  });

  it("follows the takeover step by step", () => {
    state.adoptData = { appId: "custom-portainer", operationId: "op-1" };
    state.operation = { status: "running", currentStep: "rebuild", errorMessage: null };
    renderDialog();
    expect(screen.getByRole("heading", { name: "Taking over Portainer" })).toBeTruthy();
    const steps = screen.getAllByRole("listitem");
    expect(steps.map((step) => step.getAttribute("data-state"))).toEqual(["done", "done", "running", "waiting"]);
  });

  it("shows why the takeover failed", () => {
    state.adoptData = { appId: "custom-portainer", operationId: "op-1" };
    state.operation = { status: "error", currentStep: "failed", errorMessage: "Portainer didn't start the new way, so Homeio put the old one back." };
    renderDialog();
    expect(screen.getByRole("alert").textContent).toContain("put the old one back");
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
  });
});
