"use client";

import { Link2, Loader2 } from "@/components/icons/platform-icons";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { DesktopShortcut } from "@/lib/shared/contracts/shortcuts";
import { desktopShortcutInputSchema } from "@/lib/shared/shortcut-input";
import { useSaveDesktopShortcut } from "@/modules/apps/hooks/useDesktopShortcuts";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";

type TargetKind = "url" | "port";

/** Radio group keys: next or previous option. */
const ARROW_STEPS: Readonly<Record<string, number | undefined>> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

type FormState = {
  name: string;
  kind: TargetKind;
  url: string;
  port: string;
  iconUrl: string;
};

const EMPTY_FORM: FormState = { name: "", kind: "url", url: "", port: "", iconUrl: "" };

function formFrom(shortcut: DesktopShortcut | null): FormState {
  if (!shortcut) return EMPTY_FORM;
  return {
    name: shortcut.name,
    kind: shortcut.port !== null ? "port" : "url",
    url: shortcut.url ?? "",
    port: shortcut.port !== null ? String(shortcut.port) : "",
    iconUrl: shortcut.iconUrl ?? "",
  };
}

/** What the form would send, or the first problem with it. */
export function parseShortcutForm(form: FormState) {
  const port = form.port.trim();
  return desktopShortcutInputSchema.safeParse({
    name: form.name,
    url: form.kind === "url" ? form.url : null,
    port: form.kind === "port" ? (/^\d+$/.test(port) ? Number(port) : Number.NaN) : null,
    iconUrl: form.iconUrl,
  });
}

/**
 * Add or edit a desktop shortcut: a tile that opens a URL (a router, a NAS, a
 * service on another machine) or a port on this server, with no container.
 */
export function ShortcutDialog({
  open,
  shortcut,
  onClose,
}: {
  open: boolean;
  /** The shortcut being edited; null adds a new one. */
  shortcut: DesktopShortcut | null;
  onClose: () => void;
}) {
  const saveMutation = useSaveDesktopShortcut();
  const [form, setForm] = useState<FormState>(() => formFrom(shortcut));
  const [touched, setTouched] = useState(false);
  const formId = useId();
  // Bumped each time the dialog opens or switches shortcut, so a save still
  // pending from an earlier opening cannot close the one on screen now.
  const sessionRef = useRef(0);

  useEffect(() => {
    if (!open) return;
    sessionRef.current += 1;
    setForm(formFrom(shortcut));
    setTouched(false);
    saveMutation.reset();
    // Reset only when the dialog opens or switches shortcut, not on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, shortcut?.id]);

  const parsed = parseShortcutForm(form);
  const problem = parsed.success ? null : (parsed.error.issues[0]?.message ?? "Check the fields");
  const shownProblem = touched ? problem : null;

  function update(patch: Partial<FormState>) {
    setForm((previous) => ({ ...previous, ...patch }));
  }

  async function submit() {
    setTouched(true);
    if (!parsed.success) return;
    const session = sessionRef.current;
    try {
      await saveMutation.mutateAsync({ ...parsed.data, id: shortcut?.id });
      toast.success(shortcut ? `${parsed.data.name} saved` : `${parsed.data.name} added to the desktop`);
      if (sessionRef.current === session) onClose();
    } catch {
      // The error is shown under the form.
    }
  }

  const title = shortcut ? "Edit Shortcut" : "Add Shortcut";
  const serverError = saveMutation.error instanceof Error ? saveMutation.error.message : null;

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        mobileSheet
        className="max-w-[28rem] gap-0 border-glass-border bg-popover/96 p-0 shadow-2xl shadow-black/45 backdrop-blur-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <DialogHeader className="border-b border-glass-border/50 px-5 py-4 text-left">
          <DialogTitle className="flex items-center gap-2 text-sm">
            <Link2 className="size-4" aria-hidden="true" />
            {title}
          </DialogTitle>
          <DialogDescription className="text-xs">
            A desktop tile that opens a link or a port on this server. Nothing is installed.
          </DialogDescription>
        </DialogHeader>

        <form
          id={formId}
          className="space-y-4 px-5 py-5 handheld:overflow-y-auto handheld:overscroll-contain"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <Field label="Name">
            <TextInput
              ariaLabel="Name"
              value={form.name}
              onChange={(value) => update({ name: value })}
              placeholder="Router"
              maxLength={80}
              autoFocus
            />
          </Field>

          <Field label="Opens">
            <div role="radiogroup" aria-label="Opens" className="mb-2 inline-flex rounded-lg border border-glass-border bg-secondary/35 p-0.5">
              {(["url", "port"] as const).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  role="radio"
                  aria-checked={form.kind === kind}
                  tabIndex={form.kind === kind ? 0 : -1}
                  onClick={() => update({ kind })}
                  onKeyDown={(event) => {
                    // Radio group keys: arrows move and select, focus follows.
                    const step = ARROW_STEPS[event.key];
                    if (!step) return;
                    event.preventDefault();
                    const kinds = ["url", "port"] as const;
                    const next = kinds[(kinds.indexOf(kind) + step + kinds.length) % kinds.length] ?? kind;
                    update({ kind: next });
                    const buttons = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]');
                    buttons?.[kinds.indexOf(next)]?.focus();
                  }}
                  className={`min-h-8 rounded-md px-3 text-xs font-medium transition-colors handheld:min-h-11 ${
                    form.kind === kind ? "bg-primary/15 text-foreground" : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {kind === "url" ? "A URL" : "A port on this server"}
                </button>
              ))}
            </div>
            {form.kind === "url" ? (
              <TextInput
                ariaLabel="URL"
                value={form.url}
                onChange={(value) => update({ url: value })}
                placeholder="http://192.168.1.1"
                inputMode="url"
              />
            ) : (
              <TextInput
                ariaLabel="Port"
                value={form.port}
                onChange={(value) => update({ port: value.replace(/[^\d]/g, "").slice(0, 5) })}
                placeholder="8123"
                inputMode="numeric"
              />
            )}
            <p className="text-2xs text-muted-foreground">
              {form.kind === "url"
                ? "Any http:// or https:// address: another machine, your router, a website."
                : "Opens on the address you reached Homeio at, so it works from the LAN and over Tailscale."}
            </p>
          </Field>

          <Field label="Icon URL (optional)">
            <TextInput
              ariaLabel="Icon URL"
              value={form.iconUrl}
              onChange={(value) => update({ iconUrl: value })}
              placeholder="https://cdn.jsdelivr.net/gh/walkxcode/dashboard-icons/png/home-assistant.png"
              inputMode="url"
            />
          </Field>
        </form>

        <footer className="flex items-center justify-between gap-2 border-t border-glass-border px-5 py-3">
          <span role="alert" className="min-w-0 text-xs text-status-red [overflow-wrap:anywhere]">
            {serverError ?? shownProblem ?? ""}
          </span>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="cursor-pointer rounded-[var(--radius)] border border-glass-border bg-secondary/40 px-3.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-secondary/60 handheld:min-h-11"
            >
              Cancel
            </button>
            <button
              type="submit"
              form={formId}
              disabled={saveMutation.isPending}
              className="flex cursor-pointer items-center gap-1.5 rounded-[var(--radius)] bg-primary px-3.5 py-1.5 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50 handheld:min-h-11"
            >
              {saveMutation.isPending ? <Loader2 className="size-3.5 animate-spin" /> : null}
              {shortcut ? "Save" : "Add"}
            </button>
          </div>
        </footer>
      </DialogContent>
    </Dialog>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <p className="text-xs font-semibold text-foreground">{label}</p>
      {children}
    </div>
  );
}

function TextInput({
  ariaLabel,
  value,
  onChange,
  placeholder,
  maxLength,
  inputMode,
  autoFocus,
}: {
  ariaLabel: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  maxLength?: number;
  inputMode?: "url" | "numeric";
  autoFocus?: boolean;
}) {
  return (
    <input
      type="text"
      aria-label={ariaLabel}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      placeholder={placeholder}
      maxLength={maxLength}
      inputMode={inputMode}
      autoFocus={autoFocus}
      className="h-9 w-full rounded-lg border border-glass-border bg-secondary/35 px-2.5 text-xs text-foreground placeholder:text-muted-foreground/70 focus:border-primary/50 focus:outline-none handheld:h-11 handheld:text-base"
    />
  );
}
