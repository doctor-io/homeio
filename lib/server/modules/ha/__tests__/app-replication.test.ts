import { describe, expect, it } from "vitest";
import { appReplicationRefs } from "../app-replication";

describe("appReplicationRefs", () => {
  it("collects every service image and named volume, skipping bind mounts", () => {
    const refs = appReplicationRefs({
      appId: "memos",
      stackName: "memos",
      env: { MEMOS_TAG: "0.24.0" },
      composeContent: `
services:
  memos:
    image: neosmemo/memos:\${MEMOS_TAG}
    volumes:
      - memos-data:/var/opt/memos
      - /DATA/AppData/memos:/data
      - ./config:/config:ro
  db:
    image: postgres:16
    volumes:
      - type: volume
        source: db-data
        target: /var/lib/postgresql/data
volumes:
  memos-data:
  db-data:
    name: shared-db-data
`,
    });
    expect(refs.images).toEqual([
      { appId: "memos", service: "memos", image: "neosmemo/memos:0.24.0" },
      { appId: "memos", service: "db", image: "postgres:16" },
    ]);
    expect(refs.volumes).toEqual([
      {
        appId: "memos", service: "memos",
        volume: "memos_memos-data", image: "neosmemo/memos:0.24.0",
      },
      {
        appId: "memos", service: "db",
        volume: "shared-db-data", image: "postgres:16",
      },
    ]);
  });

  it("names a build-only service image the way compose does", () => {
    const refs = appReplicationRefs({
      appId: "custom",
      stackName: "custom",
      env: {},
      composeContent: `
services:
  web:
    build: .
`,
    });
    expect(refs.images).toEqual([
      { appId: "custom", service: "web", image: "custom-web" },
    ]);
  });

  it("fails closed on an unresolved image variable", () => {
    expect(() => appReplicationRefs({
      appId: "custom",
      stackName: "custom",
      env: {},
      composeContent: `
services:
  web:
    image: example/web:\${MISSING_TAG}
`,
    })).toThrow();
  });
});
