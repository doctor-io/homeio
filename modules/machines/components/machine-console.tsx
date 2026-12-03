"use client";

import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { Machine } from "@/lib/shared/contracts/machines";
import { cn } from "@/lib/utils";
import { useMachineAction, useMachines } from "@/modules/machines/hooks/useMachines";
import { OS_LOOK } from "@/modules/machines/components/machines-app";
import { useEffect, useRef, useState } from "react";

// Board CMac_console: a machine's screen in its own window, through noVNC and
// Homeio's relay to the VNC port libvirt keeps on 127.0.0.1.

type Rfb = {
  scaleViewport: boolean;
  resizeSession: boolean;
  focus: () => void;
  disconnect: () => void;
  sendCtrlAltDel: () => void;
  sendKey: (keysym: number, code: string | null, down?: boolean) => void;
  addEventListener: (type: string, fn: (event: { detail?: { clean?: boolean } }) => void) => void;
};

/** X keysyms for typing text: Latin-1 as itself, Return, and Unicode beyond. */
function keysym(ch: string) {
  if (ch === "\n") return 0xff0d;
  if (ch === "\t") return 0xff09;
  const code = ch.codePointAt(0)!;
  return code < 0x100 ? code : 0x01000000 + code;
}

const PILL = "inline-flex h-11 items-center justify-center rounded-full px-5 text-[15px] font-bold whitespace-nowrap disabled:opacity-50";
const SMALL = "inline-flex h-[34px] items-center whitespace-nowrap rounded-full bg-surface-2 px-3.5 text-[13.5px] font-bold disabled:opacity-50";

export function MachineConsole({ machine }: { machine: Machine }) {
  const screen = useRef<HTMLDivElement>(null);
  const rfb = useRef<Rfb | null>(null);
  const [status, setStatus] = useState<"connecting" | "connected" | "closed">("connecting");
  const [attempt, setAttempt] = useState(0);
  const [pasting, setPasting] = useState(false);
  const [text, setText] = useState("");
  const { data } = useMachines();
  const live = data?.machines.find((m) => m.id === machine.id) ?? machine;
  const action = useMachineAction();
  const running = live.state === "running";

  useEffect(() => {
    if (!running || !screen.current) return;
    let cancelled = false;
    const target = screen.current;
    void import("@novnc/novnc").then(({ default: RFB }) => {
      if (cancelled) return;
      const url = `${window.location.protocol === "https:" ? "wss" : "ws"}://${window.location.host}/api/v1/machines/${machine.id}/console`;
      const client = new RFB(target, url) as unknown as Rfb;
      client.scaleViewport = true;
      client.addEventListener("connect", () => setStatus("connected"));
      client.addEventListener("disconnect", () => setStatus("closed"));
      rfb.current = client;
    });
    return () => {
      cancelled = true;
      rfb.current?.disconnect();
      rfb.current = null;
      setStatus("connecting");
    };
  }, [machine.id, running, attempt]);

  function type() {
    setPasting(false);
    if (!text || !rfb.current) return;
    for (const ch of text) {
      const k = keysym(ch);
      rfb.current.sendKey(k, null, true);
      rfb.current.sendKey(k, null, false);
    }
    setText("");
  }

  const look = OS_LOOK[live.os];
  return (
    <div className="flex h-full min-h-0 flex-col gap-2.5 px-3.5 pb-3.5 font-sans text-fg">
      <div className="flex flex-wrap items-center gap-2.5">
        <span className="flex size-[26px] items-center justify-center rounded-lg text-[12px] font-black text-white" style={{ background: look.color }}>
          {look.initial}
        </span>
        <span className={cn("inline-flex h-[26px] items-center gap-1.5 rounded-full px-[11px] text-[12.5px] font-extrabold", running ? "bg-ok-soft text-ok-ink" : "bg-surface-2 text-fg-2")}>
          <span className="size-2 rounded-full" style={{ background: running ? "#22C55E" : "#6B7180" }} />
          {running ? "Running" : "Off"}
        </span>
        <span className="flex-1" />
        <button type="button" className={SMALL} disabled={status !== "connected"} onClick={() => rfb.current?.sendCtrlAltDel()}>
          Ctrl+Alt+Del
        </button>
        <button type="button" className={SMALL} disabled={status !== "connected"} onClick={() => setPasting(true)}>
          Paste text
        </button>
        <button type="button" className={SMALL} disabled={status !== "connected"} onClick={() => void screen.current?.requestFullscreen()}>
          Full screen
        </button>
        {running ? (
          <>
            <button type="button" className={SMALL} disabled={action.isPending} onClick={() => action.mutate({ id: live.id, action: "restart" })}>
              Restart
            </button>
            <button type="button" className={cn(SMALL, "text-danger-ink")} disabled={action.isPending} onClick={() => action.mutate({ id: live.id, action: "shutdown" })}>
              Switch off
            </button>
          </>
        ) : (
          <button type="button" className={cn(SMALL, "bg-accent-fill text-white")} disabled={action.isPending} onClick={() => action.mutate({ id: live.id, action: "start" })}>
            Start
          </button>
        )}
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden rounded-[18px] bg-[#0E0F13]">
        <div ref={screen} className="absolute inset-0" />
        {!running || status !== "connected" ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-[14px] font-bold text-[#A9AEB8]">
            {!running ? "Switched off" : status === "connecting" ? "Connecting to the screen…" : "The screen closed."}
            {running && status === "closed" ? (
              <button type="button" className={SMALL} onClick={() => setAttempt((n) => n + 1)}>
                Reconnect
              </button>
            ) : null}
          </div>
        ) : null}
        {status === "connected" ? <span className="pointer-events-none absolute right-4 bottom-3 text-[12px] font-bold text-white/80">Click inside to type</span> : null}
      </div>
      <Dialog open={pasting} onOpenChange={setPasting}>
        <DialogContent
          className="sm:max-w-[480px]"
          // Back to the screen, not to the button, so the next keystrokes reach the machine.
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            rfb.current?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>Paste text</DialogTitle>
            <DialogDescription>Homeio types it into {live.name}, key by key. Shift+Enter starts a new line.</DialogDescription>
          </DialogHeader>
          <textarea
            autoFocus
            aria-label="Text to type into the machine"
            rows={4}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                type();
              }
            }}
            className="resize-none rounded-[14px] border border-line bg-surface px-4 py-3 font-mono text-[14px] outline-none focus:border-accent-fill"
          />
          <DialogFooter>
            <button type="button" className={cn(PILL, "bg-bg")} onClick={() => setPasting(false)}>
              Cancel
            </button>
            <button type="button" className={cn(PILL, "bg-accent-fill text-white")} disabled={!text} onClick={type}>
              Type it
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
