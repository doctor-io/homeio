"use client";

import { ArrowRight, X } from "@/components/icons/platform-icons";
import { cn } from "@/lib/utils";
import {
  isReadOnlyMode,
  withReadOnly,
  type ClassicConfigState,
  type PortProtocol,
} from "@/modules/apps/components/configurator/configurator-mapper";
import {
  joinImage,
  RESTART_LABELS,
  splitImage,
} from "@/modules/apps/components/store/custom-app-model";

export const FIELD =
  "h-11 w-full min-w-0 rounded-[14px] border border-line-strong bg-surface px-3.5 text-sm font-semibold text-fg outline-none focus:border-accent-fill focus:ring-[3px] focus:ring-ring/30";
const MONO_FIELD = cn(FIELD, "font-mono text-[13.5px] font-medium");
const CELL =
  "h-10 w-full min-w-0 rounded-[12px] border border-line-strong bg-surface px-3 font-mono text-[13px] text-fg outline-none focus:border-accent-fill focus:ring-[3px] focus:ring-ring/30";
const CARD = "flex flex-col gap-3 rounded-[22px] bg-surface px-[18px] py-4 shadow-[var(--shadow-hairline)]";
const SMALL_BUTTON = "h-8 rounded-full bg-surface-2 px-3 text-[13px] font-extrabold hover:bg-surface-3";

/** Compose's own units, so what the form writes reads the same in the editor. */
const MEMORY_LIMITS: Record<string, string> = {
  "": "No limit",
  "256m": "256 MB",
  "512m": "512 MB",
  "1g": "1 GB",
  "2g": "2 GB",
  "4g": "4 GB",
  "8g": "8 GB",
};

let rowCounter = 0;
const rowId = (prefix: string) => `${prefix}-new-${(rowCounter += 1)}`;

function Label({ text, children }: { text: string; children: React.ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-[5px] text-[13px] font-bold">
      {text}
      {children}
    </label>
  );
}

function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="flex size-8 shrink-0 items-center justify-center rounded-full text-fg-3 hover:bg-hover hover:text-fg"
    >
      <X className="size-4" />
    </button>
  );
}

/**
 * An app's container as a form, laid out like "Edit an app" on the canvas:
 * Container, Ports, Folders, then Environment beside them.
 */
export function ComposeForm({
  state,
  onChange,
}: {
  state: ClassicConfigState;
  onChange: (next: ClassicConfigState) => void;
}) {
  const image = splitImage(state.dockerImage);
  const set = (patch: Partial<ClassicConfigState>) => onChange({ ...state, ...patch });
  const host = state.network.trim().toLowerCase() === "host";

  // On the server's network the app listens on its own container port, so the
  // web page moves there; back on its own network, that port gets mapped again,
  // on the same port of Homeio unless it is one Homeio can't publish (below 1024).
  function changeNetwork(network: string) {
    if (network === "host") {
      const web = state.ports.find((row) => row.host.trim() === state.webUi.port.trim()) ?? state.ports[0];
      set({ network, webUi: { ...state.webUi, port: web?.container.trim() || state.webUi.port } });
      return;
    }
    const port = state.webUi.port.trim();
    set({
      network,
      ports:
        state.ports.length > 0 || !port
          ? state.ports
          : [{ id: rowId("port"), host: Number(port) >= 1024 ? port : "", container: port, protocol: "TCP" }],
    });
  }

  return (
    <div className="grid grid-cols-1 items-start gap-3 @3xl:grid-cols-2">
      <div className="flex min-w-0 flex-col gap-3">
        <section aria-label="Container" className={CARD}>
          <h2 className="text-base font-extrabold">Container</h2>
          <div className="grid grid-cols-[1.6fr_1fr] gap-2.5">
            <Label text="Image">
              <input
                className={MONO_FIELD}
                value={image.name}
                onChange={(event) => set({ dockerImage: joinImage(event.target.value, image.tag) })}
              />
            </Label>
            <Label text="Tag">
              <input
                className={MONO_FIELD}
                value={image.tag}
                onChange={(event) => set({ dockerImage: joinImage(image.name, event.target.value) })}
              />
            </Label>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <Label text="Restart">
              <select
                className={FIELD}
                value={state.restartPolicy}
                onChange={(event) => set({ restartPolicy: event.target.value })}
              >
                {Object.entries(RESTART_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
                {state.restartPolicy in RESTART_LABELS ? null : (
                  <option value={state.restartPolicy}>{state.restartPolicy}</option>
                )}
              </select>
            </Label>
            <Label text="Memory limit">
              <select className={FIELD} value={state.memoryLimit} onChange={(event) => set({ memoryLimit: event.target.value })}>
                {Object.entries(MEMORY_LIMITS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
                {state.memoryLimit in MEMORY_LIMITS ? null : <option value={state.memoryLimit}>{state.memoryLimit}</option>}
              </select>
            </Label>
          </div>
          <Label text="Network">
            <select className={FIELD} value={host ? "host" : state.network} onChange={(event) => changeNetwork(event.target.value)}>
              <option value="bridge">Own network</option>
              <option value="host">Server’s network</option>
              {host || state.network === "bridge" ? null : <option value={state.network}>{state.network}</option>}
            </select>
            <span className="text-[12.5px] font-semibold text-fg-2">
              {host
                ? "The app uses Homeio’s address and ports directly. Needed to find devices on your network, like Home Assistant, Matter or speakers."
                : "The app gets its own address; only the ports below reach it."}
            </span>
          </Label>
        </section>

        {host ? (
          <section aria-label="Ports" className={CARD}>
              <h2 className="text-base font-extrabold">Ports</h2>
              <p className="text-sm font-semibold text-fg-2">
                On the server’s network the app opens its own ports on Homeio, so there is nothing to map. Homeio only needs
                to know where its page is.
              </p>
              <label className="grid grid-cols-[1fr_160px] items-center gap-2.5 text-sm font-bold">
                Web page port
                <input
                  inputMode="numeric"
                  className={CELL}
                  value={state.webUi.port}
                  onChange={(event) => set({ webUi: { ...state.webUi, port: event.target.value } })}
                />
              </label>
            </section>
          ) : (
            <section aria-label="Ports" className={CARD}>
            <div className="flex items-center justify-between">
              <h2 className="text-base font-extrabold">Ports</h2>
              <button
                type="button"
                className={SMALL_BUTTON}
                onClick={() => set({ ports: [...state.ports, { id: rowId("port"), host: "", container: "", protocol: "TCP" }] })}
              >
                Add port
              </button>
            </div>
            {state.ports.length > 0 ? (
              <div className="grid grid-cols-[1fr_18px_1fr_96px_32px] items-center gap-2">
                <span className="text-xs font-bold text-fg-2">On Homeio</span>
                <span />
                <span className="text-xs font-bold text-fg-2">In the container</span>
                <span className="text-xs font-bold text-fg-2">Protocol</span>
                <span />
                {state.ports.map((port) => {
                  const update = (patch: Partial<typeof port>) =>
                    set({ ports: state.ports.map((row) => (row.id === port.id ? { ...row, ...patch } : row)) });
                  return (
                    <div key={port.id} className="contents">
                      <input
                        aria-label="Port on Homeio"
                        inputMode="numeric"
                        className={CELL}
                        value={port.host}
                        onChange={(event) => update({ host: event.target.value })}
                      />
                      <ArrowRight className="size-[18px] text-fg-3" />
                      <input
                        aria-label="Port in the container"
                        inputMode="numeric"
                        className={CELL}
                        value={port.container}
                        onChange={(event) => update({ container: event.target.value })}
                      />
                      <select
                        aria-label="Protocol"
                        className={cn(CELL, "font-sans font-bold")}
                        value={port.protocol}
                        onChange={(event) => update({ protocol: event.target.value as PortProtocol })}
                      >
                        <option value="TCP">TCP</option>
                        <option value="UDP">UDP</option>
                        <option value="TCP + UDP">Both</option>
                      </select>
                      <RemoveButton
                        label={`Remove port ${port.host || port.container}`}
                        onClick={() => set({ ports: state.ports.filter((row) => row.id !== port.id) })}
                      />
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-[13px] font-semibold text-fg-2">No port published: the app has no web page.</p>
            )}
          </section>
        )}

        <section aria-label="Folders" className={CARD}>
          <div className="flex items-center justify-between">
            <h2 className="text-base font-extrabold">Folders</h2>
            <button
              type="button"
              className={SMALL_BUTTON}
              onClick={() => set({ volumes: [...state.volumes, { id: rowId("volume"), host: "", container: "" }] })}
            >
              Add folder
            </button>
          </div>
          {state.volumes.length > 0 ? (
            <div className="grid grid-cols-[1fr_18px_1fr_116px_32px] items-center gap-2">
              <span className="text-xs font-bold text-fg-2">On Homeio</span>
              <span />
              <span className="text-xs font-bold text-fg-2">In the container</span>
              <span className="text-xs font-bold text-fg-2">Access</span>
              <span />
              {state.volumes.map((volume) => {
                const update = (patch: Partial<typeof volume>) =>
                  set({ volumes: state.volumes.map((row) => (row.id === volume.id ? { ...row, ...patch } : row)) });
                return (
                  <div key={volume.id} className="contents">
                    <input
                      aria-label="Folder on Homeio"
                      className={CELL}
                      value={volume.host}
                      onChange={(event) => update({ host: event.target.value })}
                    />
                    <ArrowRight className="size-[18px] text-fg-3" />
                    <input
                      aria-label="Folder in the container"
                      className={CELL}
                      value={volume.container}
                      onChange={(event) => update({ container: event.target.value })}
                    />
                    <select
                      aria-label="Access"
                      className={cn(CELL, "font-sans font-bold")}
                      value={isReadOnlyMode(volume.mode) ? "ro" : "rw"}
                      onChange={(event) => update({ mode: withReadOnly(volume.mode, event.target.value === "ro") || undefined })}
                    >
                      <option value="rw">Read, write</option>
                      <option value="ro">Read only</option>
                    </select>
                    <RemoveButton
                      label={`Remove folder ${volume.container}`}
                      onClick={() => set({ volumes: state.volumes.filter((row) => row.id !== volume.id) })}
                    />
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="text-[13px] font-semibold text-fg-2">No folder: the app keeps nothing between restarts.</p>
          )}
        </section>
      </div>

      <section aria-label="Environment" className={CARD}>
        <div className="flex items-center justify-between">
          <h2 className="text-base font-extrabold">Environment</h2>
          <button
            type="button"
            className={SMALL_BUTTON}
            onClick={() => set({ envVars: [...state.envVars, { id: rowId("env"), key: "", value: "" }] })}
          >
            Add variable
          </button>
        </div>
        {state.envVars.length > 0 ? (
          <div className="grid grid-cols-[1fr_1fr_32px] items-center gap-2">
            {state.envVars.map((row) => {
              const update = (patch: Partial<typeof row>) =>
                set({ envVars: state.envVars.map((item) => (item.id === row.id ? { ...item, ...patch } : item)) });
              return (
                <div key={row.id} className="contents">
                  <input
                    aria-label="Variable name"
                    className={cn(CELL, "text-[12.5px]")}
                    value={row.key}
                    onChange={(event) => update({ key: event.target.value })}
                  />
                  <input
                    aria-label={`Value of ${row.key || "the variable"}`}
                    className={cn(CELL, "text-[12.5px]")}
                    value={row.value}
                    onChange={(event) => update({ value: event.target.value })}
                  />
                  <RemoveButton
                    label={`Remove ${row.key || "variable"}`}
                    onClick={() => set({ envVars: state.envVars.filter((item) => item.id !== row.id) })}
                  />
                </div>
              );
            })}
          </div>
        ) : (
          <p className="text-[13px] font-semibold text-fg-2">No variables.</p>
        )}
      </section>
    </div>
  );
}
