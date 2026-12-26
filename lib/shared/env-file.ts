/** A value as Docker Compose must read it back: `p$ss #1` unquoted would lose its middle and its end. */
function quoted(value: string) {
  // ponytail: a value with ${…} is taken for a reference to another variable, so a password holding one is read as such.
  if (!/[\s#"'\\$]/.test(value) || value.includes("${")) return value;
  return `"${value.replace(/[\\"$]/g, "\\$&").replace(/\r/g, "\\r").replace(/\n/g, "\\n")}"`;
}

export function formatEnvFile(env: Record<string, string>) {
  return Object.keys(env)
    .sort((a, b) => a.localeCompare(b))
    .map((key) => `${key}=${quoted(env[key] ?? "")}`)
    .join("\n");
}

const ESCAPES: Record<string, string> = { n: "\n", r: "\r" };

export function parseEnvFileContent(content: string): Record<string, string> {
  const env: Record<string, string> = {};

  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const separatorIndex = trimmed.indexOf("=");
    if (separatorIndex <= 0) {
      continue;
    }

    const key = trimmed.slice(0, separatorIndex).trim();
    let value = trimmed.slice(separatorIndex + 1).trim();

    if (value.length > 1 && value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1).replace(/\\(.)/g, (_match, char: string) => ESCAPES[char] ?? char);
    } else if (value.length > 1 && value.startsWith("'") && value.endsWith("'")) {
      value = value.slice(1, -1);
    }

    env[key] = value;
  }

  return env;
}
