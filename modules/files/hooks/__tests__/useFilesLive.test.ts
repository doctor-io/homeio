import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { invalidateFolder } from "@/modules/files/hooks/useFilesLive";

describe("invalidateFolder", () => {
  it("refreshes every listing of the folder, and Favorites", () => {
    const client = new QueryClient();
    const spy = vi.spyOn(client, "invalidateQueries");
    invalidateFolder(client, "Documents");
    expect(spy).toHaveBeenCalledWith({ queryKey: ["files", "list", "Documents"] });
    expect(spy).toHaveBeenCalledWith({ queryKey: ["files", "favorites"] });
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("also refreshes the Trash summary for the Trash", () => {
    const client = new QueryClient();
    const spy = vi.spyOn(client, "invalidateQueries");
    invalidateFolder(client, "Trash");
    expect(spy).toHaveBeenCalledWith({ queryKey: ["files", "trash", "summary"] });
  });
});
