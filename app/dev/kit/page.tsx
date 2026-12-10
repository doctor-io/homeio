"use client";

import { useState } from "react";
import { Bell, Trash2, Upload } from "@/components/icons/platform-icons";
import { AppTile, HomeioIcon } from "@/components/icons/homeio-icon";
import { HOMEIO_ICONS, type HomeioIconName } from "@/components/icons/icon-assets";
import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress, Spinner } from "@/components/ui/progress";
import { StatusChip } from "@/components/ui/status-chip";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { ConnectionLostScreen } from "@/modules/shell/components/connection-lost-screen";
import { RebootOverlay } from "@/modules/shell/components/reboot-overlay";
import { SessionLoadingScreen } from "@/modules/shell/components/session-loading-screen";
import { Window } from "@/modules/shell/components/window";

type SystemPreview =
  | null
  | "loading"
  | "reboot"
  | "off"
  | "update"
  | "offline"
  | "reconnecting"
  | "crash";

function CrashOnRender(): React.ReactNode {
  throw new TypeError("Cannot read properties of undefined (reading 'size')");
}

// The "10 · Building blocks" board rebuilt from the real components, light and
// dark side by side, to compare against the canvas while the redesign lands.
export default function KitDevPage() {
  const [preview, setPreview] = useState<SystemPreview>(null);
  return (
    <main className="grid min-h-screen grid-cols-1 xl:grid-cols-2">
      <KitColumn theme="light" />
      <KitColumn theme="dark" />
      <section className="col-span-full flex flex-wrap items-center gap-2.5 bg-bg p-10 font-sans text-fg">
        <h2 className="mr-2 text-lg font-extrabold">System screens</h2>
        {(["loading", "reboot", "off", "update", "reconnecting", "offline", "crash"] as const).map((id) => (
          <Button key={id} variant="secondary" size="sm" onClick={() => setPreview(id)}>
            {id}
          </Button>
        ))}
        <span className="text-sm font-semibold text-fg-2">Esc closes the preview.</span>
      </section>
      {preview ? (
        <div
          className="fixed inset-0 z-[100001]"
          onKeyDown={(event) => event.key === "Escape" && setPreview(null)}
          tabIndex={-1}
          ref={(node) => node?.focus()}
        >
          {preview === "loading" ? <SessionLoadingScreen /> : null}
          {preview === "reboot" ? <RebootOverlay action="reboot" phase="waiting" /> : null}
          {preview === "off" ? <RebootOverlay action="shutdown" phase="waiting" /> : null}
          {preview === "update" ? <RebootOverlay action="update" phase="starting" /> : null}
          {preview === "crash" ? (
            <Window
              id="kit-crash"
              title="Files"
              subtitle="/DATA/media"
              icon="files"
              state="open"
              isFocused
              zIndex={1}
              onFocus={() => {}}
              onClose={() => setPreview(null)}
              onMinimize={() => setPreview(null)}
              onClosed={() => setPreview(null)}
              defaultWidth={1024}
              defaultHeight={782}
            >
              <CrashOnRender />
            </Window>
          ) : null}
          {preview === "reconnecting" || preview === "offline" ? (
            <ConnectionLostScreen
              phase="lost"
              isBrowserOffline={preview === "offline"}
              lostSince={Date.now() - 12_000}
              serverRestarted={false}
              runtime="host"
              logoSrc="/icons/homeio/homeio-box.svg"
              onCheckNow={() => setPreview(null)}
            />
          ) : null}
        </div>
      ) : null}
    </main>
  );
}

function KitColumn({ theme }: { theme: "light" | "dark" }) {
  const [on, setOn] = useState(true);
  return (
    <section className={cn(theme, "flex flex-col gap-6 bg-bg p-10 font-sans text-fg")}>
      <h1 className="text-[32px] font-extrabold tracking-[-0.02em]">
        Components · {theme}
      </h1>

      <Card title="Buttons">
        <Button>Install</Button>
        <Button variant="secondary">Later</Button>
        <Button variant="tonal">Update all</Button>
        <Button variant="link">See all</Button>
        <Button variant="destructive">Format</Button>
        <Button disabled>Installing…</Button>
        <Button size="lg">Get started</Button>
        <Button size="sm" variant="secondary">View logs</Button>
        <Button size="icon-sm" variant="secondary" aria-label="Notifications">
          <Bell />
        </Button>
      </Card>

      <Card title="Status">
        <StatusChip tone="ok" pulse>Running</StatusChip>
        <StatusChip tone="neutral">Stopped</StatusChip>
        <StatusChip tone="info">Update ready</StatusChip>
        <StatusChip tone="warn">Restarted</StatusChip>
        <StatusChip tone="danger">Crashed</StatusChip>
      </Card>

      <Card title="Fields" column>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${theme}-mount`}>Mount point</Label>
          <Input id={`${theme}-mount`} placeholder="/mnt/photos" />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${theme}-port`}>Port</Label>
          <Input id={`${theme}-port`} defaultValue="2283" aria-invalid />
          <span className="text-[13px] font-bold text-danger-ink">
            Port 2283 is used by Immich. Try 2284.
          </span>
        </div>
        <div className="flex items-center gap-4">
          <Switch checked={on} onCheckedChange={setOn} aria-label="Example switch" />
          <Switch checked={false} aria-label="Example switch off" />
        </div>
      </Card>

      <Card title="Progress" column>
        <Progress value={72} label="Backup 72% done" />
        <Progress label="Waiting" tone="ok" />
        <div className="flex items-center gap-3 text-sm font-bold">
          <Spinner /> Pulling images
        </div>
      </Card>

      <Card title="Dialogs, menus and toasts">
        <Dialog>
          <DialogTrigger asChild>
            <Button variant="destructive">Format nvme1n1p1…</Button>
          </DialogTrigger>
          <DialogContent className={theme}>
            <span className="flex size-[52px] items-center justify-center rounded-full bg-danger-soft text-danger-ink">
              <Trash2 className="size-6" />
            </span>
            <DialogHeader>
              <DialogTitle>Format nvme1n1p1?</DialogTitle>
              <DialogDescription>
                Everything on this 931 GB partition is erased. This cannot be undone.
              </DialogDescription>
            </DialogHeader>
            <Input type="password" placeholder="Password" aria-label="Password" />
            <DialogFooter>
              <DialogClose asChild>
                <Button variant="secondary">Cancel</Button>
              </DialogClose>
              <Button variant="destructive">Format</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <ContextMenu>
          <ContextMenuTrigger className="flex h-11 items-center rounded-full border border-dashed border-line-strong px-5 text-sm font-bold text-fg-2">
            Right-click here
          </ContextMenuTrigger>
          <ContextMenuContent className={theme}>
            <ContextMenuItem>Open<ContextMenuShortcut>Enter</ContextMenuShortcut></ContextMenuItem>
            <ContextMenuItem>Open with…</ContextMenuItem>
            <ContextMenuItem>Rename<ContextMenuShortcut>F2</ContextMenuShortcut></ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem variant="destructive">Move to trash<ContextMenuShortcut>Del</ContextMenuShortcut></ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>

        <Button
          variant="secondary"
          onClick={() =>
            toast.success("Jellyfin is installed", {
              description: "Running at homeio.local:8096",
              action: { label: "Open", onClick: () => {} },
            })
          }
        >
          <Upload /> Show a toast
        </Button>
      </Card>

      <Card title="House icons">
        {(Object.keys(HOMEIO_ICONS) as HomeioIconName[]).map((name) => (
          <span key={name} className="flex w-20 flex-col items-center gap-1.5 text-xs font-bold">
            <HomeioIcon name={name} size={48} lift />
            {name}
          </span>
        ))}
        <AppTile src="/icon.png" size={46} />
      </Card>
    </section>
  );
}

function Card({
  title,
  column = false,
  children,
}: {
  title: string;
  column?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3">
      <h2 className="text-lg font-extrabold">{title}</h2>
      <div
        className={cn(
          "flex gap-2.5 rounded-[22px] bg-surface p-5 shadow-[var(--shadow-hairline)]",
          column ? "flex-col gap-3" : "flex-wrap items-center",
        )}
      >
        {children}
      </div>
    </div>
  );
}
