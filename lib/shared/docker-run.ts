// Turning a pasted `docker run` line into a compose document. Pure text
// work, shared so the App Store can show the conversion while you type and the
// server can do the same conversion when it installs.

function sanitizeServiceName(value: string) {
  const sanitized = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return sanitized || "app";
}

function quoteYaml(value: string) {
  return `'${value.replace(/'/g, "''")}'`;
}

function splitShellCommand(input: string) {
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;

  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];

    if (quote) {
      if (char === quote) {
        quote = null;
        continue;
      }

      if (char === "\\" && quote === '"' && index + 1 < input.length) {
        current += input[index + 1];
        index += 1;
        continue;
      }

      current += char;
      continue;
    }

    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }

    if (/\s/.test(char)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }

    // A backslash at the end of a line continues the command on the next one,
    // which is how a long `docker run` is usually pasted. It separates words;
    // it is not a character of one.
    if (char === "\\" && (input[index + 1] === "\n" || (input[index + 1] === "\r" && input[index + 2] === "\n"))) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      index += input[index + 1] === "\r" ? 2 : 1;
      continue;
    }

    if (char === "\\" && index + 1 < input.length) {
      current += input[index + 1];
      index += 1;
      continue;
    }

    current += char;
  }

  if (quote) {
    throw new Error("Invalid docker run command: unmatched quote");
  }

  if (current.length > 0) {
    tokens.push(current);
  }

  return tokens;
}

function readOptionValue(tokens: string[], index: number) {
  if (index + 1 >= tokens.length) {
    throw new Error(`Invalid docker run command: missing value for ${tokens[index]}`);
  }
  return tokens[index + 1];
}

/**
 * Flags a compose file has no use for, so dropping them costs nothing and
 * saying so would be noise. Everything else dropped is reported.
 */
const NOISE_FLAGS = new Set([
  "-d",
  "--detach",
  "--rm",
  "-i",
  "-t",
  "-it",
  "--interactive",
  "--tty",
]);

/**
 * Flags that take no value.
 *
 * Needed because the parser's fallback assumes an unknown `--flag` followed by
 * a word is a flag and its argument — which is right for `--cap-add SYS_ADMIN`
 * and wrong for `--privileged alpine`, where the word is the image. Written
 * that way, a valid command was refused with "image is required" about an image
 * that was plainly there. Ordering hid it: `--privileged --network host alpine`
 * parsed, because the next token began with a dash.
 *
 * Not exhaustive — Docker has more — but a flag missing from here fails the
 * same way it always did, and every one people actually paste is present.
 */
const VALUELESS_FLAGS = new Set([
  ...NOISE_FLAGS,
  "--privileged",
  "--init",
  "--read-only",
  "--no-healthcheck",
  "--oom-kill-disable",
  "--publish-all",
  "-P",
  "--disable-content-trust",
  "--sig-proxy",
  "--quiet",
  "-q",
]);

/**
 * Turns a `docker run` line into a compose document.
 *
 * Only --name, --restart, -p/--publish, -e/--env and -v/--volume are translated. Every
 * other flag used to be skipped in silence, which made the conversion quietly
 * lie: a command carrying `--privileged --network host --cap-add SYS_ADMIN`
 * produced a container with none of the three, measured, and nothing said so.
 * The app then does not work and the reason is invisible, because the compose
 * on screen looks like a faithful translation of what was pasted.
 *
 * Nothing is invented to close that gap. What was dropped is written at the top
 * of the file the user can open and edit, so the omission is stated where they
 * will go looking. Translating `--privileged` instead would mean a pasted line
 * can ask for the host kernel — a decision to take deliberately, not a side
 * effect of the converter getting cleverer.
 */
export function convertDockerRunToCompose(command: string, fallbackServiceName: string) {
  const tokens = splitShellCommand(command.trim());
  const dropped: string[] = [];
  let index = 0;

  if (tokens[index] === "docker") {
    index += 1;
  }

  if (tokens[index] === "container" && tokens[index + 1] === "run") {
    index += 2;
  } else if (tokens[index] === "run") {
    index += 1;
  } else {
    throw new Error("Invalid docker run command: must start with `docker run`");
  }

  const env: string[] = [];
  const ports: string[] = [];
  const volumes: string[] = [];
  let containerName = "";
  let restart = "unless-stopped";

  while (index < tokens.length) {
    const token = tokens[index];

    if (token === "--") {
      index += 1;
      break;
    }

    if (!token.startsWith("-")) {
      break;
    }

    if (token === "--name") {
      containerName = readOptionValue(tokens, index);
      index += 2;
      continue;
    }

    if (token.startsWith("--name=")) {
      containerName = token.slice("--name=".length);
      index += 1;
      continue;
    }

    if (token === "--restart") {
      restart = readOptionValue(tokens, index);
      index += 2;
      continue;
    }

    if (token.startsWith("--restart=")) {
      restart = token.slice("--restart=".length);
      index += 1;
      continue;
    }

    if (token === "-p" || token === "--publish") {
      ports.push(readOptionValue(tokens, index));
      index += 2;
      continue;
    }

    if (token.startsWith("--publish=")) {
      ports.push(token.slice("--publish=".length));
      index += 1;
      continue;
    }

    if (token.startsWith("-p") && token.length > 2) {
      ports.push(token.slice(2));
      index += 1;
      continue;
    }

    if (token === "-e" || token === "--env") {
      env.push(readOptionValue(tokens, index));
      index += 2;
      continue;
    }

    if (token.startsWith("--env=")) {
      env.push(token.slice("--env=".length));
      index += 1;
      continue;
    }

    if (token.startsWith("-e") && token.length > 2) {
      env.push(token.slice(2));
      index += 1;
      continue;
    }

    if (token === "-v" || token === "--volume") {
      volumes.push(readOptionValue(tokens, index));
      index += 2;
      continue;
    }

    if (token.startsWith("--volume=")) {
      volumes.push(token.slice("--volume=".length));
      index += 1;
      continue;
    }

    if (token.startsWith("-v") && token.length > 2) {
      volumes.push(token.slice(2));
      index += 1;
      continue;
    }

    if (token.includes("=")) {
      dropped.push(token.split("=")[0]);
      index += 1;
      continue;
    }

    if (
      !VALUELESS_FLAGS.has(token) &&
      token.startsWith("--") &&
      index + 1 < tokens.length &&
      !tokens[index + 1].startsWith("-")
    ) {
      dropped.push(`${token} ${tokens[index + 1]}`);
      index += 2;
      continue;
    }

    // Bare switches: -d, --rm, --privileged. The first two change nothing a
    // compose file expresses; the rest do, and used to vanish without a word.
    if (!NOISE_FLAGS.has(token)) dropped.push(token);
    index += 1;
  }

  const image = tokens[index];
  if (!image) {
    throw new Error("Invalid docker run command: image is required");
  }
  index += 1;

  const commandArgs = tokens.slice(index);
  const serviceName = sanitizeServiceName(containerName || fallbackServiceName);

  const lines = [
    "services:",
    `  ${serviceName}:`,
    `    image: ${quoteYaml(image)}`,
    `    restart: ${quoteYaml(restart)}`,
  ];

  if (containerName) {
    lines.push(`    container_name: ${quoteYaml(containerName)}`);
  }

  if (env.length > 0) {
    lines.push("    environment:");
    for (const item of env) {
      lines.push(`      - ${quoteYaml(item)}`);
    }
  }

  if (ports.length > 0) {
    lines.push("    ports:");
    for (const port of ports) {
      lines.push(`      - ${quoteYaml(port)}`);
    }
  }

  if (volumes.length > 0) {
    lines.push("    volumes:");
    for (const volume of volumes) {
      lines.push(`      - ${quoteYaml(volume)}`);
    }
  }

  if (commandArgs.length > 0) {
    lines.push(`    command: ${quoteYaml(commandArgs.join(" "))}`);
  }

  if (dropped.length > 0) {
    // A key, not a comment. The install path parses this document and dumps it
    // again to attach `x-casaos`, and js-yaml does not carry comments across —
    // a notice written as `#` reached the unit test and never the file. `x-`
    // extensions are explicitly allowed by the validator and survive the round
    // trip, so this is still there when the user opens the compose.
    lines.push(
      "x-homeio:",
      "  dockerRunNotCarriedOver:",
      ...[...new Set(dropped)].map((flag) => `    - ${quoteYaml(flag)}`),
      "  note: >-",
      "    Converted from a docker run command. Homeio translates --name, --restart,",
      "    -p/--publish, -e/--env and -v/--volume only; the flags above were",
      "    dropped. Add them here by hand if the app needs them.",
    );
  }

  return lines.join("\n");
}
