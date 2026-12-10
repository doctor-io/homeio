import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("acme-client", () => ({ default: {} }));
vi.mock("@/lib/server/modules/integrations/cloudflare-api", () => ({}));
vi.mock("@/lib/server/modules/integrations/cloudflare-tunnel-config", () => ({}));
vi.mock("@/lib/server/modules/integrations/cloudflare-tunnel-exposure", () => ({}));
vi.mock("@/lib/server/modules/network/overview-service", () => ({}));
vi.mock("@/lib/server/modules/system/update-service", () => ({ isContainerRuntime: () => false }));
vi.mock("@/lib/server/modules/system/settings-store", () => ({ readSetting: async () => [], writeSetting: async () => undefined }));
vi.mock("@/lib/server/platform/nginx", () => ({}));
vi.mock("@/lib/server/logging/logger", () => ({ logServerAction: vi.fn() }));

import { addDomain, nginxSite } from "@/lib/server/modules/network/domains";

describe("domains", () => {
  it("serves HTTPS by handing every path to the site on port 80", () => {
    const site = nginxSite("homeio.example.com");
    expect(site).toContain("server_name homeio.example.com;");
    expect(site).toContain("ssl_certificate /etc/homeio/certs/homeio.example.com/fullchain.pem;");
    expect(site).toContain("proxy_pass http://127.0.0.1:80;");
    expect(site).toContain("proxy_set_header Upgrade $http_upgrade;");
  });

  it("refuses a name that is not a full domain before touching anything", async () => {
    await expect(addDomain({ domain: "homeio" })).rejects.toThrow("full name");
    await expect(addDomain({ domain: "homeio.example.com; rm -rf /" })).rejects.toThrow("full name");
  });
});
