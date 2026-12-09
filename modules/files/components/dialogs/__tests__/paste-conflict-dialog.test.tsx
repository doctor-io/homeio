// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PasteConflictDialog } from "@/modules/files/components/dialogs/file-manager-dialogs";

describe("PasteConflictDialog", () => {
  it("cancels the whole paste on Escape (and Android Back) instead of skipping one item", () => {
    const onSkip = vi.fn();
    const onSkipAll = vi.fn();
    render(<PasteConflictDialog conflictName="notes.txt" onReplace={vi.fn()} onKeepBoth={vi.fn()} onSkip={onSkip} onSkipAll={onSkipAll} />);
    fireEvent.keyDown(screen.getByRole("dialog", { name: "File conflict" }), { key: "Escape" });
    expect(onSkipAll).toHaveBeenCalledTimes(1);
    expect(onSkip).not.toHaveBeenCalled();
  });
});
