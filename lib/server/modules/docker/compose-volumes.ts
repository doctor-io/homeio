import "server-only";

import path from "node:path";
import yaml from "js-yaml";
import {
  classifyServiceBindMountOwnership,
  type BindMountOwnershipOverride,
} from "@/lib/server/modules/docker/app-data-ownership";

/**
 * Compose volumes, read and rewritten line by line rather than through a YAML
 * parser so a rewrite keeps the template's comments, quotes and layout: which
 * bind mounts a stack needs, who must own them, and named volumes turned into
 * folders under the app's data root.
 */

export type ComposeStorageMappingStrategy =
  | "legacy_named_source"
  | "app_target_path";

type ParsedListItem = {
  prefix: string;
  spec: string;
  quote: "'" | '"' | null;
  comment: string;
};

type ParsedComposeVolumeSpec = {
  source: string;
  target: string;
  mode: string | null;
};

type ComposeStorageReferences = {
  bindMountDirectories: Set<string>;
  namedVolumeSources: Set<string>;
};

type ServiceOwnershipContext = {
  image: string | null;
  user: string | null;
  env: Record<string, string>;
};

type ParsedKeyValueLine = {
  key: string;
  value: string;
  comment: string;
  quote: "'" | '"' | null;
};

type ParsedLongFormVolumeItem = {
  end: number;
  fields: Partial<Record<"type" | "source" | "target", string>>;
  fieldLines: Partial<Record<"type" | "source" | "target", number>>;
};

export function interpolateComposeVariables(
  composeContent: string,
  env: Record<string, string>,
) {
  return composeContent.replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g, (match, key: string) => {
    if (!Object.prototype.hasOwnProperty.call(env, key)) {
      return match;
    }

    return env[key] ?? "";
  });
}

function isBlankOrComment(line: string) {
  const trimmed = line.trim();
  return trimmed.length === 0 || trimmed.startsWith("#");
}

function getIndentation(line: string) {
  return line.length - line.trimStart().length;
}

/**
 * Splits a YAML scalar from its trailing ` # comment` and surrounding quotes,
 * keeping both so a rewrite can put them back.
 */
function splitScalar(raw: string) {
  let remainder = raw;
  let quote: "'" | '"' | null = null;
  let comment = "";
  let quoteState: "'" | '"' | null = null;
  let commentStart = -1;

  for (let index = 0; index < remainder.length; index += 1) {
    const char = remainder[index];

    if (char === "'" || char === '"') {
      if (quoteState === char) {
        quoteState = null;
      } else if (quoteState === null) {
        quoteState = char;
      }
      continue;
    }

    if (char === "#" && quoteState === null && index > 0 && /\s/.test(remainder[index - 1])) {
      commentStart = index;
      break;
    }
  }

  if (commentStart >= 0) {
    comment = remainder.slice(commentStart - 1);
    remainder = remainder.slice(0, commentStart - 1).trimEnd();
  }

  if (
    (remainder.startsWith('"') && remainder.endsWith('"')) ||
    (remainder.startsWith("'") && remainder.endsWith("'"))
  ) {
    quote = remainder[0] as "'" | '"';
    remainder = remainder.slice(1, -1);
  }

  return { value: remainder, quote, comment };
}

function parseListItem(line: string): ParsedListItem | null {
  const match = line.match(/^(\s*-\s+)(.+)$/);
  if (!match) return null;

  const { value, quote, comment } = splitScalar(match[2].trimEnd());
  const spec = value.trim();
  if (!spec) return null;

  return { prefix: match[1], spec, quote, comment };
}

function parseComposeVolumeSpec(spec: string): ParsedComposeVolumeSpec | null {
  if (spec.includes(": ")) {
    return null;
  }

  const parts = spec.split(":");
  if (parts.length < 2) {
    return null;
  }

  const source = parts[0]?.trim();
  const target = parts[1]?.trim();

  if (!source || !target || !target.startsWith("/")) {
    return null;
  }

  const modeRaw = parts.slice(2).join(":").trim();

  return {
    source,
    target,
    mode: modeRaw.length > 0 ? modeRaw : null,
  };
}

function parseKeyValueLine(line: string): ParsedKeyValueLine | null {
  const trimmed = line.trim();
  const match = trimmed.match(/^([A-Za-z0-9_.-]+):\s*(.*?)\s*$/);
  if (!match) {
    return null;
  }

  const { value, quote, comment } = splitScalar(match[2] ?? "");
  return { key: match[1], value: value.trim(), comment, quote };
}

function isLikelyNamedVolumeSource(source: string) {
  if (!source) return false;
  if (source.startsWith("/")) return false;
  if (source.startsWith("./") || source.startsWith("../")) return false;
  if (source === "." || source === "..") return false;
  if (source.startsWith("~")) return false;
  if (source.startsWith("$")) return false;
  if (source.includes("/")) return false;
  return true;
}

export function isPathWithinRoot(candidate: string, root: string) {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function normalizeContainerTargetPath(target: string) {
  const normalizedTarget = path.posix.normalize(target);
  const segments = normalizedTarget
    .split("/")
    .filter((segment) => segment.length > 0 && segment !== "." && segment !== "..");

  if (segments.length === 0) {
    return "data";
  }

  return path.join(...segments);
}

function resolveNamedVolumeBindSource(input: {
  appDataRoot: string;
  appId: string;
  source: string;
  target: string;
  strategy: ComposeStorageMappingStrategy;
}) {
  if (input.strategy === "legacy_named_source") {
    return path.join(input.appDataRoot, input.source);
  }

  if (input.appId.trim().length === 0) {
    throw new Error("appId is required for app_target_path storage mapping");
  }

  const appScopedRoot = path.join(input.appDataRoot, input.appId);
  const relativeTargetPath = normalizeContainerTargetPath(input.target);
  const bindSource = path.join(/* turbopackIgnore: true */ appScopedRoot, relativeTargetPath);

  if (!isPathWithinRoot(bindSource, appScopedRoot)) {
    throw new Error(
      `Generated bind mount path escapes app root for appId "${input.appId}"`,
    );
  }

  return bindSource;
}

function resolveAppScopedBindSource(appDataRoot: string, appId: string, target: string) {
  return resolveNamedVolumeBindSource({
    appDataRoot,
    appId,
    source: "__ignored__",
    target,
    strategy: "app_target_path",
  });
}

function shouldRewriteAppDataBindSource(input: {
  appDataRoot: string;
  /** Other app-data folders a template may name, like the /DATA/AppData CasaOS templates write. */
  otherAppDataRoots?: string[];
  appId: string;
  source: string;
  target: string;
  strategy: ComposeStorageMappingStrategy;
}) {
  if (input.strategy !== "app_target_path") {
    return false;
  }

  const roots = [input.appDataRoot, ...(input.otherAppDataRoots ?? [])];
  if (!path.isAbsolute(input.source) || !roots.some((root) => isPathWithinRoot(input.source, root))) {
    return false;
  }

  const appScopedRoot = path.join(input.appDataRoot, input.appId);
  if (isPathWithinRoot(input.source, appScopedRoot)) {
    return false;
  }

  const desiredSource = resolveAppScopedBindSource(input.appDataRoot, input.appId, input.target);
  return path.resolve(input.source) !== path.resolve(/* turbopackIgnore: true */ desiredSource);
}

/** The folder the compose itself names for a volume, inside the app's own; null when it is not app data. */
function resolveDeclaredBindSource(input: {
  appDataRoot: string;
  otherAppDataRoots?: string[];
  appId: string;
  source: string;
}) {
  const { appDataRoot, appId } = input;
  const appScopedRoot = path.join(appDataRoot, appId);
  if (isLikelyNamedVolumeSource(input.source)) {
    const named = path.join(appScopedRoot, input.source);
    return isPathWithinRoot(named, appScopedRoot) ? named : null;
  }

  // Store templates write /DATA/AppData/$AppID/...
  const source = input.source.replace(/\$(?:AppID\b|\{AppID\})/g, () => appId);
  if (!path.isAbsolute(source)) return null;
  const root = [appDataRoot, ...(input.otherAppDataRoots ?? [])].find((candidate) => isPathWithinRoot(source, candidate));
  const relative = root ? path.relative(root, source) : "";
  if (!relative) return null;
  return relative.split(path.sep)[0] === appId ? path.join(appDataRoot, relative) : path.join(appScopedRoot, relative);
}

/**
 * Naming each folder after its path in the container breaks two things: a folder
 * two services share under different paths becomes two, and two folders mounted
 * at the same path become one. Returns the declared folders to keep as written.
 *
 * Only those: every other app keeps the folders it has always had, so installing
 * it again finds its data. For the same reason a folder already filled under its
 * old name stays there.
 */
function findFoldersToKeep(
  volumes: Array<{ declared: string; mapped: string }>,
  hasData: (directory: string) => boolean,
) {
  const candidates = volumes.filter(
    ({ declared }) =>
      hasData(declared) || !volumes.some((other) => other.declared === declared && hasData(other.mapped)),
  );
  const kept = new Set<string>();

  for (;;) {
    const placed = volumes.map(({ declared, mapped }) => ({ declared, at: kept.has(declared) ? declared : mapped }));
    // Two volumes must share a place exactly when the compose gives them the same folder.
    const broken = new Set(
      placed
        .filter((volume) => placed.some((other) => (other.declared === volume.declared) !== (other.at === volume.at)))
        .map((volume) => volume.declared),
    );
    const found = candidates.filter(({ declared }) => broken.has(declared) && !kept.has(declared));
    if (found.length === 0) return kept;
    for (const { declared } of found) kept.add(declared);
  }
}

function parseLongFormVolumeItem(lines: string[], startIndex: number): ParsedLongFormVolumeItem {
  const startLine = lines[startIndex];
  const itemIndent = getIndentation(startLine);
  let end = startIndex + 1;

  while (end < lines.length) {
    const line = lines[end];
    if (isBlankOrComment(line)) {
      end += 1;
      continue;
    }

    if (getIndentation(line) <= itemIndent) {
      break;
    }

    end += 1;
  }

  const fields: ParsedLongFormVolumeItem["fields"] = {};
  const fieldLines: ParsedLongFormVolumeItem["fieldLines"] = {};
  const firstInline = parseKeyValueLine(startLine.replace(/^(\s*-\s+)/, ""));
  if (firstInline && (firstInline.key === "type" || firstInline.key === "source" || firstInline.key === "target")) {
    fields[firstInline.key] = firstInline.value;
    fieldLines[firstInline.key] = startIndex;
  }

  for (let index = startIndex + 1; index < end; index += 1) {
    const parsed = parseKeyValueLine(lines[index]);
    if (!parsed) continue;
    if (parsed.key === "type" || parsed.key === "source" || parsed.key === "target") {
      fields[parsed.key] = parsed.value;
      fieldLines[parsed.key] = index;
    }
  }

  return {
    end,
    fields,
    fieldLines,
  };
}

/**
 * Walks compose lines, tracking the key path each value line sits under
 * (`["services", "web", "volumes"]`). Key-only lines build the path and are not
 * visited. `visit` may return the index of the last line it consumed, to step
 * over a multi-line item.
 */
function walkComposeLines(
  lines: string[],
  visit: (line: string, index: number, pathKeys: string[]) => number | void,
) {
  const pathStack: Array<{ indent: number; key: string }> = [];

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const indent = getIndentation(line);
    while (pathStack.length > 0 && indent <= pathStack[pathStack.length - 1].indent) {
      pathStack.pop();
    }

    const keyMatch = trimmed.match(/^([A-Za-z0-9_.-]+):(\s*#.*)?$/);
    if (keyMatch) {
      pathStack.push({
        indent,
        key: keyMatch[1],
      });
      continue;
    }

    const lastConsumed = visit(line, index, pathStack.map((entry) => entry.key));
    if (typeof lastConsumed === "number") index = lastConsumed;
  }
}

type ServiceVolume = { serviceName: string; index: number } & (
  | { form: "short"; listItem: ParsedListItem; spec: ParsedComposeVolumeSpec }
  | { form: "long"; item: ParsedLongFormVolumeItem }
);

/**
 * Visits every entry of each `services.<name>.volumes` list, short
 * (`/src:/dst:ro`) or long form. A long-form visit may return the index its
 * item now ends at, when it inserted lines into it.
 */
function forEachServiceVolume(lines: string[], visit: (volume: ServiceVolume) => number | void) {
  walkComposeLines(lines, (line, index, pathKeys) => {
    if (pathKeys.length !== 3 || pathKeys[0] !== "services" || pathKeys[2] !== "volumes") return;

    const listItem = parseListItem(line);
    if (!listItem) return;

    const serviceName = pathKeys[1];
    const spec = parseComposeVolumeSpec(listItem.spec);
    if (spec) {
      visit({ serviceName, index, form: "short", listItem, spec });
      return;
    }

    const item = parseLongFormVolumeItem(lines, index);
    return (visit({ serviceName, index, form: "long", item }) ?? item.end) - 1;
  });
}

function collectServiceOwnershipContext(lines: string[]) {
  const serviceContexts = new Map<string, ServiceOwnershipContext>();

  walkComposeLines(lines, (line, _index, pathKeys) => {
    if (pathKeys.length < 2 || pathKeys[0] !== "services") {
      return;
    }

    const serviceName = pathKeys[1];
    const context = serviceContexts.get(serviceName) ?? {
      image: null,
      user: null,
      env: {},
    };

    const parsed = parseKeyValueLine(line);
    if (
      pathKeys.length === 2 &&
      parsed &&
      parsed.value.length > 0 &&
      (parsed.key === "image" || parsed.key === "user")
    ) {
      if (parsed.key === "image") {
        context.image = parsed.value;
      } else {
        context.user = parsed.value;
      }
      serviceContexts.set(serviceName, context);
      return;
    }

    if (pathKeys.length === 3 && pathKeys[2] === "environment") {
      if (parsed && parsed.key.length > 0) {
        context.env[parsed.key] = parsed.value;
        serviceContexts.set(serviceName, context);
        return;
      }

      const listItem = parseListItem(line);
      if (!listItem) {
        return;
      }

      const separatorIndex = listItem.spec.indexOf("=");
      if (separatorIndex <= 0) {
        return;
      }

      const key = listItem.spec.slice(0, separatorIndex).trim();
      const value = listItem.spec.slice(separatorIndex + 1).trim();
      if (!key) {
        return;
      }

      context.env[key] = value;
      serviceContexts.set(serviceName, context);
    }
  });

  return serviceContexts;
}

function resolveBindMountOwnershipOverride(
  context: ServiceOwnershipContext,
  target: string,
) {
  const resolution = classifyServiceBindMountOwnership({
    image: context.image,
    user: context.user,
    env: context.env,
    targetPath: target,
  });

  if (resolution.source === "fallback") {
    return null;
  }

  return {
    uid: resolution.uid,
    gid: resolution.gid,
  };
}

export function collectComposeBindMountOwnershipOverrides(composeContent: string) {
  const lines = composeContent.split(/\r?\n/);
  const serviceContexts = collectServiceOwnershipContext(lines);
  const overrides = new Map<string, BindMountOwnershipOverride>();

  forEachServiceVolume(lines, (volume) => {
    const serviceContext = serviceContexts.get(volume.serviceName);
    if (!serviceContext) return;

    const { source, target } = volume.form === "short" ? volume.spec : volume.item.fields;
    if (!source || !target || !path.isAbsolute(source)) return;

    const ownership = resolveBindMountOwnershipOverride(serviceContext, target);
    if (ownership) {
      overrides.set(source, { directoryPath: source, uid: ownership.uid, gid: ownership.gid });
    }
  });

  return Array.from(overrides.values());
}

export function resolveComposeBindMountOwnershipOverrides(
  composeContent: string,
  env: Record<string, string>,
) {
  return collectComposeBindMountOwnershipOverrides(
    interpolateComposeVariables(composeContent, env),
  );
}

export function collectMaterializationDirectories(
  bindMountDirectories: Iterable<string>,
  ownershipOverrides: Iterable<BindMountOwnershipOverride>,
) {
  const directoriesToEnsure = new Set(bindMountDirectories);
  for (const { directoryPath } of ownershipOverrides) {
    directoriesToEnsure.add(directoryPath);
  }

  return directoriesToEnsure;
}

function rewriteKeyValueLine(
  line: string,
  expectedKey: string,
  nextValue: string,
  quote?: "'" | '"' | null,
) {
  const prefixMatch = line.match(/^(\s*-\s+|\s*)/);
  const prefix = prefixMatch?.[1] ?? "";
  const lineWithoutPrefix = prefix.trim() === "-" ? line.slice(prefix.length) : line.trimStart();
  const parsed = parseKeyValueLine(lineWithoutPrefix.trim());
  const trailingComment = parsed?.comment ?? "";
  const quoteChar = quote ?? parsed?.quote ?? null;
  const serializedValue = quoteChar ? `${quoteChar}${nextValue}${quoteChar}` : nextValue;
  return `${prefix}${expectedKey}: ${serializedValue}${trailingComment}`;
}

function findTopLevelSectionEnd(lines: string[], startIndex: number) {
  for (let index = startIndex; index < lines.length; index += 1) {
    const line = lines[index];
    if (isBlankOrComment(line)) continue;
    if (getIndentation(line) === 0) {
      return index;
    }
  }

  return lines.length;
}

function removeTopLevelVolumeDefinitions(lines: string[], namesToRemove: Set<string>) {
  if (namesToRemove.size === 0) {
    return;
  }

  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    const trimmed = line.trim();

    if (!(getIndentation(line) === 0 && /^volumes:(\s*#.*)?$/.test(trimmed))) {
      index += 1;
      continue;
    }

    const sectionStart = index;
    const sectionEnd = findTopLevelSectionEnd(lines, index + 1);
    const entries: Array<{ name: string; start: number; end: number }> = [];

    let cursor = sectionStart + 1;
    while (cursor < sectionEnd) {
      const entryLine = lines[cursor];
      if (isBlankOrComment(entryLine)) {
        cursor += 1;
        continue;
      }

      const indent = getIndentation(entryLine);
      const entryMatch = entryLine.trim().match(/^([A-Za-z0-9_.-]+):(\s*#.*)?$/);

      if (indent !== 2 || !entryMatch) {
        cursor += 1;
        continue;
      }

      let end = cursor + 1;
      while (end < sectionEnd) {
        const maybeNested = lines[end];
        if (isBlankOrComment(maybeNested)) {
          end += 1;
          continue;
        }

        if (getIndentation(maybeNested) <= 2) {
          break;
        }

        end += 1;
      }

      entries.push({
        name: entryMatch[1],
        start: cursor,
        end,
      });

      cursor = end;
    }

    if (entries.length === 0) {
      index = sectionEnd;
      continue;
    }

    const removable = entries.filter((entry) => namesToRemove.has(entry.name));
    if (removable.length === 0) {
      index = sectionEnd;
      continue;
    }

    if (removable.length === entries.length) {
      lines.splice(sectionStart, sectionEnd - sectionStart);
      continue;
    }

    removable
      .sort((left, right) => right.start - left.start)
      .forEach((entry) => {
        lines.splice(entry.start, entry.end - entry.start);
      });

    index = sectionStart + 1;
  }
}

function shouldCollectBindMountSource(source: string, cleanupRoots: string[]) {
  if (!path.isAbsolute(source)) {
    return false;
  }

  return cleanupRoots.some((root) => isPathWithinRoot(source, root));
}

export function collectComposeStorageReferences(
  composeContent: string,
  cleanupRoots: string[],
): ComposeStorageReferences {
  const bindMountDirectories = new Set<string>();
  const namedVolumeSources = new Set<string>();

  forEachServiceVolume(composeContent.split(/\r?\n/), (volume) => {
    const source = volume.form === "short" ? volume.spec.source : volume.item.fields.source;
    if (!source) return;

    if (shouldCollectBindMountSource(source, cleanupRoots)) {
      bindMountDirectories.add(source);
    } else if (isLikelyNamedVolumeSource(source)) {
      namedVolumeSources.add(source);
    }
  });

  return {
    bindMountDirectories,
    namedVolumeSources,
  };
}

// Volumes declared `external: true` belong to whoever created them, so they are never turned into folders.
function readExternalVolumeNames(composeContent: string): Set<string> {
  try {
    const parsed = yaml.load(composeContent) as { volumes?: Record<string, unknown> } | null;
    const volumes = parsed?.volumes;
    if (!volumes || typeof volumes !== "object") return new Set();
    return new Set(
      Object.entries(volumes)
        .filter(([, value]) => {
          const external = (value as { external?: unknown } | null)?.external;
          return external === true || (typeof external === "object" && external !== null);
        })
        .map(([name]) => name),
    );
  } catch {
    return new Set();
  }
}

export function normalizeComposeStorageBindings(
  composeContent: string,
  stacksRoot: string,
  appDataRoot: string,
  options?: {
    appId?: string;
    strategy?: ComposeStorageMappingStrategy;
    otherAppDataRoots?: string[];
    /** Whether a folder already holds something, from an install before this one. */
    hasData?: (directory: string) => boolean;
  },
) {
  const strategy = options?.strategy ?? "legacy_named_source";
  const appId = options?.appId ?? "";
  const otherAppDataRoots = options?.otherAppDataRoots;

  const lines = composeContent.split(/\r?\n/);
  const bindMountDirectories = new Set<string>();
  const convertedNamedVolumes = new Set<string>();
  const externalVolumes = readExternalVolumeNames(composeContent);

  const mapToTarget = (source: string, target: string) => {
    if (externalVolumes.has(source)) return null;
    if (isLikelyNamedVolumeSource(source)) {
      convertedNamedVolumes.add(source);
      return {
        bindSource: resolveNamedVolumeBindSource({ appDataRoot, appId, source, target, strategy }),
        wasNamedVolume: true,
      };
    }
    if (shouldRewriteAppDataBindSource({ appDataRoot, otherAppDataRoots, appId, source, target, strategy })) {
      return { bindSource: resolveAppScopedBindSource(appDataRoot, appId, target), wasNamedVolume: false };
    }
    return null;
  };

  const declaredFolder = (source: string) => resolveDeclaredBindSource({ appDataRoot, otherAppDataRoots, appId, source });
  const appFolders: Array<{ declared: string; mapped: string }> = [];
  if (strategy === "app_target_path") {
    forEachServiceVolume(lines, (volume) => {
      const { source, target } = volume.form === "short" ? volume.spec : volume.item.fields;
      if (!source || !target || externalVolumes.has(source)) return;
      const declared = declaredFolder(source);
      if (declared) appFolders.push({ declared, mapped: mapToTarget(source, target)?.bindSource ?? path.resolve(source) });
    });
  }
  const foldersToKeep = findFoldersToKeep(appFolders, options?.hasData ?? (() => false));

  // The folder a volume should bind instead of what it names, or null to leave it.
  const resolveBindSource = (source: string, target: string) => {
    const resolved = mapToTarget(source, target);
    const declared = resolved && declaredFolder(source);
    return resolved && declared && foldersToKeep.has(declared) ? { ...resolved, bindSource: declared } : resolved;
  };

  forEachServiceVolume(lines, (volume) => {
    if (volume.form === "short") {
      const { listItem, spec } = volume;
      const resolved = resolveBindSource(spec.source, spec.target);
      if (!resolved) return;

      const rewrittenSpec = spec.mode
        ? `${resolved.bindSource}:${spec.target}:${spec.mode}`
        : `${resolved.bindSource}:${spec.target}`;
      const quotedSpec = listItem.quote ? `${listItem.quote}${rewrittenSpec}${listItem.quote}` : rewrittenSpec;

      lines[volume.index] = `${listItem.prefix}${quotedSpec}${listItem.comment}`;
      bindMountDirectories.add(resolved.bindSource);
      return;
    }

    const { item } = volume;
    const { source, target } = item.fields;
    if (!source || !target) return;

    const resolved = resolveBindSource(source, target);
    if (!resolved) return;

    let itemEnd = item.end;
    const sourceLineIndex = item.fieldLines.source;
    if (typeof sourceLineIndex === "number") {
      lines[sourceLineIndex] = rewriteKeyValueLine(lines[sourceLineIndex], "source", resolved.bindSource);
    }

    const typeLineIndex = item.fieldLines.type;
    if (typeof typeLineIndex === "number") {
      lines[typeLineIndex] = rewriteKeyValueLine(lines[typeLineIndex], "type", "bind");
    } else if (resolved.wasNamedVolume && typeof sourceLineIndex === "number") {
      const indent = " ".repeat(getIndentation(lines[sourceLineIndex]));
      lines.splice(sourceLineIndex, 0, `${indent}type: bind`);
      itemEnd += 1;
    }

    bindMountDirectories.add(resolved.bindSource);
    return itemEnd;
  });

  removeTopLevelVolumeDefinitions(lines, convertedNamedVolumes);

  return {
    composeContent: lines.join("\n"),
    bindMountDirectories,
    convertedNamedVolumes,
  };
}
