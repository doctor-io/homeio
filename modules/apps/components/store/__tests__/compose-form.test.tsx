/* @vitest-environment jsdom */

import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import {
  createDefaultClassicState,
  type ClassicConfigState,
} from "@/modules/apps/components/configurator/configurator-mapper";
import { ComposeForm } from "@/modules/apps/components/store/compose-form";

function Harness() {
  const [state, setState] = useState<ClassicConfigState>(() => ({
    ...createDefaultClassicState({ title: "Vaultwarden", iconUrl: "" }),
    ports: [{ id: "p", host: "8081", container: "80", protocol: "TCP" }],
    webUi: { protocol: "http", host: "", port: "8081", path: "" },
  }));
  return <ComposeForm state={state} onChange={setState} />;
}

describe("ComposeForm network", () => {
  it("swaps the port table for the web page port on the server's network, and back", () => {
    render(<Harness />);
    expect(screen.getByLabelText("Port on Homeio")).toHaveProperty("value", "8081");

    fireEvent.change(screen.getByLabelText(/Network/), { target: { value: "host" } });
    expect(screen.queryByLabelText("Port on Homeio")).toBeNull();
    // The app now listens on its container port directly.
    expect(screen.getByLabelText("Web page port")).toHaveProperty("value", "80");

    fireEvent.change(screen.getByLabelText(/Network/), { target: { value: "bridge" } });
    expect(screen.getByLabelText("Port on Homeio")).toHaveProperty("value", "8081");
  });

  it("maps the web page port again when an app on the server's network had none", () => {
    function HostHarness() {
      const [state, setState] = useState<ClassicConfigState>(() => ({
        ...createDefaultClassicState({ title: "whoami", iconUrl: "" }),
        network: "host",
        ports: [],
        webUi: { protocol: "http", host: "", port: "80", path: "" },
      }));
      return <ComposeForm state={state} onChange={setState} />;
    }
    render(<HostHarness />);
    fireEvent.change(screen.getByLabelText(/Network/), { target: { value: "bridge" } });
    // 80 can't be published by Homeio: left for the person to choose.
    expect(screen.getByLabelText("Port on Homeio")).toHaveProperty("value", "");
    expect(screen.getByLabelText("Port in the container")).toHaveProperty("value", "80");
  });
});
