import "server-only";

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import type { StoreAppEnvDefinition } from "@/lib/shared/contracts/apps";
import {
  type AppDefinition,
  parseEnvironment,
  parsePortNumber,
  parseVolumes,
} from "@/lib/server/modules/store/casaos-compose-mapper";

export const HOMEIO_APP_FILE = "homeio.yml";

/** The id ends up in file paths and compose project names, so it stays a plain slug. */
const APP_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const ICON_FILES = ["icon.svg", "icon.png", "icon.webp"];

type Raw = Record<string, unknown>;

export type HomeioMapOptions = {
  /** Language of the texts. Falls back to English. */
  locale?: string;
  /** Category id -> display name, from the store's store.yml. */
  categoryNames?: Record<string, string>;
  /** Turns a path inside the store (Apps/<id>/icon.svg) into the URL the browser loads. */
  assetUrl?: (storePath: string) => string;
};

function asRecord(value: unknown): Raw {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Raw) : {};
}

function localized(value: unknown, locale: string): string | null {
  if (typeof value === "string") return value.trim() || null;
  const texts = asRecord(value);
  for (const key of [locale, "en"]) {
    const text = texts[key];
    if (typeof text === "string" && text.trim()) return text.trim();
  }
  return null;
}

/** `${KEY:-fallback}` -> fallback, `${KEY}` -> "", anything else is already the value. */
function interpolationDefault(value: string) {
  const match = value.match(/^\$\{[^}:-]+(?::?-([^}]*))?\}$/);
  return match ? (match[1] ?? "") : value;
}

/** The host port the main service publishes for the web UI's container port. */
function resolvePublishedPort(service: Raw, containerPort: number): number | null {
  const ports = Array.isArray(service.ports) ? service.ports : [];
  for (const entry of ports) {
    if (typeof entry === "string") {
      const parts = entry.split("/")[0].split(":");
      if (parts.length >= 2 && Number(parts.at(-1)) === containerPort) {
        return parsePortNumber(parts.at(-2));
      }
      continue;
    }
    const mapping = asRecord(entry);
    if (Number(mapping.target) === containerPort) return parsePortNumber(mapping.published);
  }
  return null;
}

export function parseHomeioApp(appDir: string, options: HomeioMapOptions = {}): AppDefinition {
  const locale = options.locale ?? "en";
  const assetUrl = options.assetUrl ?? ((storePath: string) => storePath);
  const folder = path.basename(appDir);
  const composePath = path.resolve(appDir, "docker-compose.yml");

  const meta = asRecord(yaml.load(readFileSync(path.join(appDir, HOMEIO_APP_FILE), "utf8")));
  const compose = asRecord(yaml.load(readFileSync(composePath, "utf8")));

  const appId = meta.id;
  if (typeof appId !== "string" || !APP_ID_PATTERN.test(appId)) {
    throw new Error(`Invalid app id in ${appDir}`);
  }

  const name = typeof meta.name === "string" ? meta.name.trim() : "";
  const description = localized(meta.description, locale);
  if (!name || !description) {
    throw new Error(`${appId} needs a name and a description`);
  }

  const services = asRecord(compose.services);
  const mainServiceName = typeof meta.main === "string" ? meta.main : "";
  const mainService = asRecord(services[mainServiceName]);
  if (!services[mainServiceName]) {
    throw new Error(`${appId}: main service "${mainServiceName}" is not in the compose`);
  }

  const containerPort = Number(meta.port);
  const port = resolvePublishedPort(mainService, containerPort);
  if (port === null) {
    throw new Error(`${appId}: main service does not publish port ${containerPort}`);
  }

  // Only what homeio.yml declares is asked. The answers go to the stack's .env,
  // so a variable only has an effect if the compose reads it as ${KEY:-default}.
  const envMeta = asRecord(meta.env);
  const environment = parseEnvironment(mainService);
  const env = Object.keys(envMeta)
    .filter((key) => key in environment)
    .sort((left, right) => left.localeCompare(right))
    .map((key): StoreAppEnvDefinition => {
      const item = asRecord(envMeta[key]);
      return {
        name: key,
        label: localized(item.label, locale) ?? undefined,
        description: localized(item.description, locale) ?? undefined,
        default: interpolationDefault(environment[key]),
      };
    });

  const category = typeof meta.category === "string" ? meta.category : "";
  const icon = ICON_FILES.find((file) => existsSync(path.join(appDir, file)));
  const shotsDir = path.join(appDir, "screenshots");
  const screenshots = existsSync(shotsDir)
    ? readdirSync(shotsDir)
        .filter((file) => file.endsWith(".webp"))
        .sort((left, right) => left.localeCompare(right))
    : [];
  // Store-relative, so the same string works whatever the store is called on disk.
  const inStore = (...parts: string[]) =>
    assetUrl(path.posix.join(path.basename(path.dirname(appDir)), folder, ...parts));

  return {
    appId,
    templateName: appId,
    name,
    tagline: localized(meta.tagline, locale),
    description,
    platform: "Docker Compose",
    note: description,
    categories: [options.categoryNames?.[category] ?? category],
    logoUrl: icon ? inStore(icon) : null,
    repositoryUrl: "",
    stackFile: "docker-compose.yml",
    composePath,
    env,
    screenshots: screenshots.map((file) => inStore("screenshots", file)),
    image:
      typeof mainService.image === "string" && mainService.image.trim()
        ? mainService.image.trim()
        : null,
    volumes: parseVolumes(mainService),
    port,
    scheme: typeof meta.scheme === "string" && meta.scheme.trim() ? meta.scheme.trim() : "http",
    index: typeof meta.index === "string" && meta.index.trim() ? meta.index.trim() : "/",
    mainServiceName,
  };
}

function idList(value: unknown) {
  return (Array.isArray(value) ? value : []).filter((id): id is string => typeof id === "string");
}

export function parseHomeioStore(storePath: string, locale = "en") {
  const store = asRecord(yaml.load(readFileSync(path.join(storePath, "store.yml"), "utf8")));
  if (store.format !== 1) {
    throw new Error(`Unsupported store format "${String(store.format)}"`);
  }

  const categoryNames: Record<string, string> = {};
  for (const entry of Array.isArray(store.categories) ? store.categories : []) {
    const category = asRecord(entry);
    const name = localized(category.name, locale);
    if (typeof category.id === "string" && name) categoryNames[category.id] = name;
  }

  return {
    categoryNames,
    categoryEntries: Object.values(categoryNames).map((name) => ({ name })),
    featuredAppIds: idList(store.featured),
    recommendedAppIds: idList(store.recommended),
  };
}
