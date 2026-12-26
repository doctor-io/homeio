import { toast } from "sonner";

function copyWithSelection(text: string) {
  const previous = document.activeElement as HTMLElement | null;
  const field = document.createElement("textarea");
  field.value = text;
  field.style.position = "fixed";
  field.style.opacity = "0";
  // Inside the open dialog: it takes the focus back from anything outside it,
  // and the copy command then finds nothing selected.
  (previous?.closest('[role="dialog"]') ?? document.body).appendChild(field);
  field.focus({ preventScroll: true });
  field.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    field.remove();
    previous?.focus({ preventScroll: true });
  }
}

// navigator.clipboard is missing on plain http (how Homeio is often opened on
// the LAN) and some browsers refuse it outright, so fall back to the older
// copy command before giving up.
export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return copyWithSelection(text);
  }
}

/** For a copy button that shows nothing itself. `what` starts the sentence: "Address copied". */
export async function copyAndTell(text: string, what = "Address") {
  if (await copyText(text)) toast.success(`${what} copied`);
  else toast.error("Couldn’t copy it", { description: text });
}
