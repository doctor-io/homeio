/* @vitest-environment jsdom */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const installCustomApp = vi.fn();

vi.mock("@/modules/apps/hooks/StoreActionsContext", () => ({
  useSharedStoreActions: () => ({ installCustomApp }),
}));

import { ComposeRisksError } from "@/modules/apps/hooks/useStoreActions";
import { CustomAppPage } from "@/modules/apps/components/store/custom-app-page";
import {
  foundRows,
  readCompose,
  readDockerRun,
  splitImage,
  suggestName,
} from "@/modules/apps/components/store/custom-app-model";

const LINKDING = `services:
  linkding:
    image: sissbruecker/linkding:latest
    ports:
      - "9090:9090"
    volumes:
      - ./data:/etc/linkding/data
    environment:
      - LD_SUPERUSER_NAME=ahmed
      - LD_SUPERUSER_PASSWORD=\${LD_PASSWORD}
    restart: unless-stopped
`;

describe("custom app model", () => {
  it("reads a compose file the way the canvas lists it", () => {
    const reading = readCompose(LINKDING);
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.serviceCount).toBe(1);
    expect(foundRows(reading.state, "homeio.local")).toEqual([
      { k: "Image", v: "sissbruecker/linkding:latest" },
      { k: "Web page", v: "Port 9090 → homeio.local:9090" },
      { k: "Data", v: "./data → /etc/linkding/data" },
      { k: "Variables", v: "2 · 1 needs a value", warn: "LD_SUPERUSER_PASSWORD" },
      { k: "Restart", v: "unless-stopped" },
    ]);
  });

  it("says why a file can't be read", () => {
    expect(readCompose("services: [")).toMatchObject({ ok: false, error: expect.stringMatching(/^Not valid YAML/) });
    expect(readCompose("name: x")).toEqual({ ok: false, error: "No services in this file" });
  });

  it("converts a docker run command", () => {
    const reading = readDockerRun(
      "docker run -d --name it-tools --restart unless-stopped -p 8080:80 -e TZ=Europe/Paris corentinth/it-tools:latest",
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.containerName).toBe("it-tools");
    expect(reading.reading.state.dockerImage).toBe("corentinth/it-tools:latest");
    expect(reading.reading.state.ports[0]).toMatchObject({ host: "8080", container: "80" });
    expect(readDockerRun("docker pull nginx")).toEqual({ ok: false, error: "must start with `docker run`" });
  });

  it("names an app after its service or its image", () => {
    expect(splitImage("corentinth/it-tools")).toEqual({ name: "corentinth/it-tools", tag: "latest" });
    expect(splitImage("registry:5000/a/b:1.2")).toEqual({ name: "registry:5000/a/b", tag: "1.2" });
    expect(suggestName("linkding", "x/linkding:1")).toBe("linkding");
    expect(suggestName("app", "corentinth/it-tools:latest")).toBe("it-tools");
  });
});

describe("Add a custom app", () => {
  beforeEach(() => {
    installCustomApp.mockReset().mockResolvedValue({ appId: "linkding" });
  });

  function setup() {
    const onStarted = vi.fn();
    render(
      <div className="@container/store">
        <CustomAppPage onOpenSidebar={vi.fn()} onStarted={onStarted} />
      </div>,
    );
    return { onStarted };
  }

  it("installs a compose file and opens the app page", async () => {
    const { onStarted } = setup();
    expect(screen.getByRole("heading", { level: 1, name: "Add a custom app" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Docker Compose" }).getAttribute("aria-selected")).toBe("true");

    fireEvent.change(screen.getByLabelText("Compose file"), { target: { value: LINKDING } });
    expect(screen.getByRole("status").textContent).toBe("Valid · 1 service");
    const found = screen.getByRole("region", { name: "What Homeio found" });
    expect(within(found).getByText("LD_SUPERUSER_PASSWORD")).toBeTruthy();

    fireEvent.click(within(found).getByRole("button", { name: "Install linkding" }));

    await waitFor(() => expect(onStarted).toHaveBeenCalledWith("linkding"));
    expect(installCustomApp).toHaveBeenCalledWith({
      name: "linkding",
      sourceType: "docker-compose",
      source: LINKDING,
      acknowledgeRisks: false,
    });
  });

  it("won't install a file it can't read", () => {
    setup();
    fireEvent.change(screen.getByLabelText("Compose file"), { target: { value: "services: [" } });
    expect(screen.getByRole("status").textContent).toMatch(/^Not valid YAML/);
    expect((screen.getByRole("button", { name: /^Install/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("converts docker run as you type, and shows it as compose", () => {
    setup();
    fireEvent.click(screen.getByRole("tab", { name: "docker run" }));
    fireEvent.change(screen.getByRole("textbox", { name: "docker run command" }), {
      target: { value: "docker run -d --name it-tools -p 8080:80 -e TZ=Europe/Paris corentinth/it-tools:latest" },
    });

    expect(screen.getByRole("status").textContent).toBe("Converted");
    expect(within(screen.getByRole("region", { name: "Network" })).getByText("8080")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Variables and folders" })).getByText("Europe/Paris")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Install it-tools" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Show as compose" }));
    expect((screen.getByLabelText("Compose file") as HTMLTextAreaElement).value).toContain("image: 'corentinth/it-tools:latest'");
  });

  it("sends the docker run command itself when installing from it", async () => {
    setup();
    fireEvent.click(screen.getByRole("tab", { name: "docker run" }));
    const command = "docker run --name it-tools -p 8080:80 corentinth/it-tools";
    fireEvent.change(screen.getByRole("textbox", { name: "docker run command" }), { target: { value: command } });
    fireEvent.click(screen.getByRole("button", { name: "Install it-tools" }));

    await waitFor(() =>
      expect(installCustomApp).toHaveBeenCalledWith({
        name: "it-tools",
        sourceType: "docker-run",
        source: command,
        acknowledgeRisks: false,
      }),
    );
  });

  it("edits the compose file through the form", () => {
    setup();
    fireEvent.change(screen.getByLabelText("Compose file"), { target: { value: LINKDING } });
    fireEvent.click(screen.getByRole("tab", { name: "Form" }));

    const container = screen.getByRole("region", { name: "Container" });
    fireEvent.change(within(container).getByLabelText("Tag"), { target: { value: "1.31" } });
    fireEvent.click(screen.getByRole("button", { name: "Show as compose" }));

    expect((screen.getByLabelText("Compose file") as HTMLTextAreaElement).value).toContain("sissbruecker/linkding:1.31");
  });

  it("asks before installing an app that wants host access", async () => {
    installCustomApp
      .mockRejectedValueOnce(new ComposeRisksError("needs ack", [{ code: "privileged", service: "app", detail: "Runs privileged" }]))
      .mockResolvedValueOnce({ appId: "my-app" });
    const { onStarted } = setup();

    fireEvent.click(screen.getByRole("button", { name: "Install my-app" }));
    const notice = await screen.findByRole("alertdialog", { name: "Confirm host access" });
    expect(within(notice).getByText(/Runs privileged/)).toBeTruthy();
    fireEvent.click(within(notice).getByRole("button", { name: "I understand, install anyway" }));

    await waitFor(() => expect(onStarted).toHaveBeenCalledWith("my-app"));
    expect(installCustomApp).toHaveBeenLastCalledWith(expect.objectContaining({ acknowledgeRisks: true }));
  });
});
