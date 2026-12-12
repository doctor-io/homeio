import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const findInstalledStackByAppIdMock = vi.fn();
const dbExecuteMock = vi.fn();
const returningMock = vi.fn();
const byKeyMock = vi.fn();
const allRowsMock = vi.fn();

vi.mock("@/lib/server/modules/apps/stacks-repository", () => ({
  findInstalledStackByAppId: (...args: unknown[]) => findInstalledStackByAppIdMock(...args),
}));

vi.mock("@/lib/server/db/drizzle", () => ({
  db: {
    execute: (...args: unknown[]) => dbExecuteMock(...args),
    delete: () => ({ where: () => ({ returning: () => returningMock() }) }),
    // `.where().limit()` is the lookup by row key; awaiting `.from()` reads every row.
    select: () => ({
      from: () =>
        Object.assign(Promise.resolve().then(() => allRowsMock()), {
          where: () => ({ limit: () => Promise.resolve(byKeyMock()) }),
        }),
    }),
  },
}));

import { deleteCustomStoreTemplate, findCustomStoreTemplateByAppId } from "@/lib/server/modules/store/custom-apps";

function row(appId: string, composeContent: string) {
  return {
    appId,
    name: appId,
    iconUrl: null,
    webUiUrl: null,
    sourceType: "docker-compose",
    sourceText: composeContent,
    composeContent,
    repositoryUrl: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

describe("deleteCustomStoreTemplate", () => {
  beforeEach(() => {
    findInstalledStackByAppIdMock.mockReset();
    returningMock.mockReset();
    dbExecuteMock.mockReset();
    byKeyMock.mockReset();
    allRowsMock.mockReset();
    byKeyMock.mockReturnValue([]);
    allRowsMock.mockReturnValue([]);
    dbExecuteMock.mockResolvedValue({ rows: [{ table_exists: "custom_store_apps" }] });
  });

  it("refuses to remove the definition of an installed app", async () => {
    // The definition is what redeploys and updates read from, so dropping it
    // under a running stack would strand it.
    byKeyMock.mockReturnValue([row("plex", "name: plex\nservices:\n  plex:\n    image: plex\n")]);
    findInstalledStackByAppIdMock.mockResolvedValue({ appId: "plex", status: "installed" });

    await expect(deleteCustomStoreTemplate("plex")).rejects.toThrow(
      /Uninstall this app before removing/i,
    );
    expect(returningMock).not.toHaveBeenCalled();
  });

  it("removes a leftover definition that was never installed", async () => {
    const leftover = row("custom-leftover", "services:\n  app:\n    image: nginx:alpine\nname: custom-leftover\n");
    byKeyMock.mockReturnValue([leftover]);
    findInstalledStackByAppIdMock.mockResolvedValue(null);
    returningMock.mockResolvedValue([leftover]);

    const removed = await deleteCustomStoreTemplate("custom-leftover");
    expect(removed.isCustom).toBe(true);
  });

  it("removes an app whose compose names it differently from its row key", async () => {
    // Stored as custom-web-httrack, listed in the store as web-httrack.
    const named = row("custom-web-httrack", "name: web-httrack\nservices:\n  web-httrack:\n    image: nginx:alpine\n");
    allRowsMock.mockReturnValue([named]);
    findInstalledStackByAppIdMock.mockResolvedValue(null);
    returningMock.mockResolvedValue([named]);

    const removed = await deleteCustomStoreTemplate("web-httrack");
    expect(removed.appId).toBe("web-httrack");
    expect(findInstalledStackByAppIdMock).toHaveBeenCalledWith("web-httrack");
  });

  it("reports a missing definition rather than succeeding quietly", async () => {
    findInstalledStackByAppIdMock.mockResolvedValue(null);

    await expect(deleteCustomStoreTemplate("nope")).rejects.toThrow(/not found/i);
  });
});

describe("findCustomStoreTemplateByAppId", () => {
  beforeEach(() => {
    dbExecuteMock.mockResolvedValue({ rows: [{ table_exists: "custom_store_apps" }] });
    byKeyMock.mockReturnValue([]);
  });

  it("finds an app by the id the store lists it under", async () => {
    allRowsMock.mockReturnValue([
      row("custom-web-httrack", "name: web-httrack\nservices:\n  web-httrack:\n    image: nginx:alpine\n"),
    ]);

    const found = await findCustomStoreTemplateByAppId("web-httrack");
    expect(found?.stackFile).toBe("custom/custom-web-httrack/docker-compose.yml");
  });

  it("answers null for an id no row produces", async () => {
    allRowsMock.mockReturnValue([row("custom-other", "services:\n  app:\n    image: nginx\nname: custom-other\n")]);
    expect(await findCustomStoreTemplateByAppId("web-httrack")).toBeNull();
  });
});
