"use client";

import { AppTile } from "@/components/icons/homeio-icon";
import { Copy, ExternalLink, Link2, Monitor, Pencil, Trash2 } from "@/components/icons/platform-icons";
import { ContextMenuContent, ContextMenuItem, ContextMenuSeparator } from "@/components/ui/context-menu";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useDesktopLinks } from "@/hooks/useDesktopLinks";
import { isHttpUrl, type DesktopLink } from "@/lib/shared/contracts/desktop-links";
import { useId, useState } from "react";
import { toast } from "sonner";

const FIELD =
  "h-12 w-full min-w-0 rounded-[14px] border border-line-strong bg-surface px-4 text-[15px] font-semibold text-fg outline-none focus:border-accent-fill focus:ring-[3px] focus:ring-ring/30 aria-[invalid=true]:border-danger-ink";

const ICONS_CDN = "https://cdn.jsdelivr.net/gh/walkxcode/dashboard-icons/png";

/** The icon a link shows: the one set, else dashboard-icons by its name ("Home Assistant" → home-assistant.png). */
export function linkIconSrc(link: Pick<DesktopLink, "name" | "iconUrl">) {
  if (link.iconUrl) return link.iconUrl;
  const slug = link.name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return slug ? `${ICONS_CDN}/${slug}.png` : null;
}

export function openLink(url: string) {
  window.open(url, "_blank", "noopener,noreferrer");
}

const shortAddress = (url: string) => url.replace(/^https?:\/\//i, "").replace(/\/$/, "");

/** A link's tile: its icon, or a link glyph when the image is missing or fails to load. */
export function LinkTile({ link, size, lift, className }: { link: DesktopLink; size: number; lift?: boolean; className?: string }) {
  const src = linkIconSrc(link);
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <AppTile
      src={src && failed !== src ? src : null}
      size={size}
      lift={lift}
      className={className}
      onError={() => setFailed(src)}
      fallback={<Link2 className="size-[45%] text-fg-2" />}
    />
  );
}

/**
 * "Add a link" (board CExt_link): a desktop tile that opens an address, with
 * nothing installed. Given a link, the same dialog edits it.
 */
export function DesktopLinkDialog({
  link,
  open,
  onOpenChange,
}: {
  link?: DesktopLink;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { save } = useDesktopLinks();
  const id = useId();
  const [url, setUrl] = useState(link?.url ?? "");
  const [name, setName] = useState(link?.name ?? "");
  const [iconUrl, setIconUrl] = useState(link?.iconUrl ?? "");
  const urlValid = url.trim().length === 0 || isHttpUrl(url.trim());
  const iconValid = iconUrl.trim().length === 0 || isHttpUrl(iconUrl.trim());
  const ready = isHttpUrl(url.trim()) && name.trim().length > 0 && iconValid;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="gap-[18px] p-7 pb-6 font-sans sm:max-w-[600px]">
        <form
          className="flex flex-col gap-[18px]"
          onSubmit={(event) => {
            event.preventDefault();
            if (!ready) return;
            save.mutate(
              { id: link?.id, name: name.trim(), url: url.trim(), iconUrl: iconUrl.trim() || null },
              {
                onSuccess: (saved) => {
                  toast.success(link ? `${saved.name} saved` : `${saved.name} is on the desktop`);
                  onOpenChange(false);
                },
              },
            );
          }}
        >
          <div className="flex items-center gap-4">
            {link ? (
              <LinkTile link={{ ...link, name, iconUrl: iconValid ? iconUrl.trim() || null : null }} size={64} className="shadow-[0_4px_14px_rgba(0,0,0,0.14)]" />
            ) : (
              <span className="flex size-16 shrink-0 items-center justify-center rounded-[20px] bg-[#E8590C] shadow-[0_4px_14px_rgba(0,0,0,0.14)]">
                <Monitor className="size-[34px] text-white" strokeWidth={2.2} />
              </span>
            )}
            <div className="flex min-w-0 flex-col gap-1">
              <DialogTitle className="text-[28px] leading-tight font-extrabold tracking-[-0.02em]">{link ? "Edit link" : "Add a link"}</DialogTitle>
              <DialogDescription className="text-[15px] font-medium text-fg-2">
                A tile on the desktop that opens an address. Nothing is installed.
              </DialogDescription>
            </div>
          </div>
          <div className="flex flex-col gap-2">
            <label htmlFor={`${id}-url`} className="text-sm font-extrabold">
              Address
            </label>
            <input
              id={`${id}-url`}
              autoFocus
              type="url"
              className={FIELD}
              value={url}
              placeholder="https://192.168.1.39:8006"
              aria-invalid={!urlValid}
              aria-describedby={urlValid ? undefined : `${id}-url-hint`}
              onChange={(event) => setUrl(event.target.value)}
            />
            {urlValid ? null : (
              <span id={`${id}-url-hint`} className="text-[13px] font-semibold text-danger-ink">
                Use an address starting with http:// or https://.
              </span>
            )}
          </div>
          <label className="flex flex-col gap-2 text-sm font-extrabold">
            Name
            <input className={FIELD} value={name} maxLength={80} placeholder="Proxmox" onChange={(event) => setName(event.target.value)} />
          </label>
          <div className="flex flex-col gap-2">
            <label htmlFor={`${id}-icon`} className="text-sm font-extrabold">
              Icon
            </label>
            <input
              id={`${id}-icon`}
              aria-describedby={`${id}-icon-hint`}
              type="url"
              className={FIELD}
              value={iconUrl}
              placeholder="https://…/icon.png"
              aria-invalid={!iconValid}
              onChange={(event) => setIconUrl(event.target.value)}
            />
            <span id={`${id}-icon-hint`} className="text-[13px] font-semibold text-fg-2">
              {iconValid ? "An image address. Found by its name when you leave it empty." : "Use an address starting with http:// or https://."}
            </span>
          </div>
          {save.error ? (
            <p role="alert" className="rounded-2xl bg-danger-soft px-4 py-3 text-sm font-semibold text-danger-ink">
              {save.error.message}
            </p>
          ) : null}
          <div className="flex items-center gap-2.5">
            <span className="flex-1" />
            <button type="button" onClick={() => onOpenChange(false)} className="h-11 rounded-full bg-surface-2 px-5 text-[15px] font-bold hover:bg-surface-3">
              Cancel
            </button>
            <button
              type="submit"
              disabled={save.isPending || !ready}
              className="h-11 rounded-full bg-accent-fill px-[22px] text-[15px] font-extrabold text-white hover:brightness-110 disabled:opacity-50"
            >
              {save.isPending ? "Saving…" : link ? "Save" : "Add"}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** "Right-click a link" (board CExt_linktile): nothing runs, so no start, stop, logs or update. */
export function DesktopLinkMenuContent({
  link,
  onEdit,
  onRemove,
}: {
  link: DesktopLink;
  onEdit: () => void;
  onRemove: () => void;
}) {
  return (
    <ContextMenuContent aria-label={link.name} className="w-[300px]">
      <div className="flex flex-col px-2.5 pt-2 pb-2.5">
        <span className="truncate text-[15px] font-extrabold">{link.name}</span>
        <span className="truncate text-[12.5px] font-semibold text-fg-2">Link · {shortAddress(link.url)}</span>
      </div>
      <ContextMenuItem onSelect={() => openLink(link.url)}>
        <ExternalLink /> Open
      </ContextMenuItem>
      <ContextMenuItem
        onSelect={() =>
          void navigator.clipboard.writeText(link.url).then(
            () => toast.success("Address copied"),
            () => toast.error("Couldn’t copy the address"),
          )
        }
      >
        <Copy /> Copy address
      </ContextMenuItem>
      <ContextMenuItem onSelect={onEdit}>
        <Pencil /> Name, icon and link…
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem variant="destructive" onSelect={onRemove}>
        <Trash2 /> Remove
      </ContextMenuItem>
    </ContextMenuContent>
  );
}
