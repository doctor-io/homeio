import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  parseHomeioApp,
  parseHomeioStore,
} from "@/lib/server/modules/store/homeio-mapper";

const META = `id: demo
name: Demo
tagline: { en: Short, fr: Court }
description:
  en: English text
  fr: Texte français
category: ai
main: web
port: 8080
env:
  TOKEN:
    label: { en: Token, fr: Jeton }
    description: { en: Your token, fr: Votre jeton }
  REGION: {}
  PLAIN: {}
  NOT_IN_COMPOSE: {}
`;

const COMPOSE = `name: demo
services:
  web:
    image: example/demo:1.2.3
    environment:
      TOKEN: \${TOKEN:-}
      REGION: \${REGION:-eu-west}
      PLAIN: \${PLAIN}
      MODE: prod
    ports:
      - target: 8080
        published: "3050"
        protocol: tcp
    volumes:
      - type: bind
        source: /DATA/AppData/$AppID/data
        target: /data
`;

describe("homeio mapper", () => {
  let store = "";
  let appDir = "";

  async function writeApp(files: Record<string, string>) {
    for (const [name, content] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(appDir, name)), { recursive: true });
      await writeFile(path.join(appDir, name), content, "utf8");
    }
  }

  beforeEach(async () => {
    store = await mkdtemp(path.join(os.tmpdir(), "homeio-store-"));
    appDir = path.join(store, "Apps", "demo");
    await writeApp({ "homeio.yml": META, "docker-compose.yml": COMPOSE });
  });

  afterEach(async () => {
    await rm(store, { recursive: true, force: true });
  });

  it("maps an app to the shape the catalog expects", async () => {
    await writeApp({
      "icon.svg": "<svg/>",
      "screenshots/2.webp": "",
      "screenshots/1.webp": "",
      "screenshots/notes.txt": "",
    });

    const app = parseHomeioApp(appDir, {
      categoryNames: { ai: "AI" },
      assetUrl: (storePath) => `/assets/${storePath}`,
    });

    expect(app).toMatchObject({
      appId: "demo",
      name: "Demo",
      description: "English text",
      categories: ["AI"],
      image: "example/demo:1.2.3",
      port: 3050,
      scheme: "http",
      index: "/",
      mainServiceName: "web",
      volumes: ["/DATA/AppData/$AppID/data:/data"],
      logoUrl: "/assets/Apps/demo/icon.svg",
      screenshots: ["/assets/Apps/demo/screenshots/1.webp", "/assets/Apps/demo/screenshots/2.webp"],
      composePath: path.join(appDir, "docker-compose.yml"),
    });
  });

  it("asks only for the variables homeio.yml declares, with the default the compose gives", () => {
    // MODE is an internal setting and NOT_IN_COMPOSE has nothing to change.
    expect(parseHomeioApp(appDir).env).toEqual([
      { name: "PLAIN", label: undefined, description: undefined, default: "" },
      { name: "REGION", label: undefined, description: undefined, default: "eu-west" },
      { name: "TOKEN", label: "Token", description: "Your token", default: "" },
    ]);
  });

  it("uses the requested language and falls back to English", async () => {
    const french = parseHomeioApp(appDir, { locale: "fr" });
    expect(french.description).toBe("Texte français");
    expect(french.env.find((item) => item.name === "TOKEN")?.label).toBe("Jeton");

    expect(parseHomeioApp(appDir, { locale: "de" }).description).toBe("English text");
  });

  it("has no icon when the app ships none", () => {
    expect(parseHomeioApp(appDir).logoUrl).toBeNull();
  });

  it("refuses an id that is not a plain slug", async () => {
    await writeApp({ "homeio.yml": META.replace("id: demo", "id: ../evil") });
    expect(() => parseHomeioApp(appDir)).toThrow(/Invalid app id/);
  });

  it("refuses an app whose main service is missing or does not publish the port", async () => {
    await writeApp({ "homeio.yml": META.replace("main: web", "main: nope") });
    expect(() => parseHomeioApp(appDir)).toThrow(/main service "nope"/);

    await writeApp({ "homeio.yml": META.replace("port: 8080", "port: 9999") });
    expect(() => parseHomeioApp(appDir)).toThrow(/does not publish port 9999/);
  });

  it("reads the port from the short compose syntax too", async () => {
    await writeApp({
      "docker-compose.yml": COMPOSE.replace(
        /ports:[\s\S]*?protocol: tcp\n/,
        'ports:\n      - "3051:8080/tcp"\n',
      ),
    });
    expect(parseHomeioApp(appDir).port).toBe(3051);
  });

  describe("store.yml", () => {
    it("lists categories, featured and recommended apps in the requested language", async () => {
      await writeFile(
        path.join(store, "store.yml"),
        `format: 1
categories:
  - { id: ai, name: { en: AI, fr: IA } }
  - { id: games, name: { en: Games, fr: Jeux } }
featured: [demo, 7]
recommended: [plex, jellyfin]
`,
        "utf8",
      );

      expect(parseHomeioStore(store, "fr")).toEqual({
        categoryNames: { ai: "IA", games: "Jeux" },
        categoryEntries: [{ name: "IA" }, { name: "Jeux" }],
        featuredAppIds: ["demo"],
        recommendedAppIds: ["plex", "jellyfin"],
      });
    });

    it("refuses a format it does not know", async () => {
      await writeFile(path.join(store, "store.yml"), "format: 2\n", "utf8");
      expect(() => parseHomeioStore(store)).toThrow(/Unsupported store format "2"/);
    });
  });
});
