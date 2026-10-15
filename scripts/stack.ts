/**
 * Runs the whole docker stack in one of two modes, or tears everything down.
 *
 *   bun run dev      → wallets keeps the money in its own Postgres (only local code)
 *   bun run start    → the external Wallet API (WALLET_API_URL + its SQS queues, root
 *                      .env) holds the money; wallets keeps only the user → wallet link
 *   bun run destroy  → removes containers, volumes and built images of both modes
 *
 * Each mode is its own compose project (own volumes), so local wallets and wallets
 * linked to the external API never share a database. Both publish the same ports,
 * so starting one stops the other first.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const BASE_FILE = "docker-compose.yml";
const REMOTE_WALLETS_FILE = "docker-compose.remote-wallets.yml";

const DEV_PROJECT = "crash-game";
const START_PROJECT = "crash-game-remote";
// Compose's default project name before `name:` was set in docker-compose.yml.
const LEGACY_PROJECT = "fullstack-challange";
const ALL_PROJECTS = [DEV_PROJECT, START_PROJECT, LEGACY_PROJECT];

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "0.0.0.0", "[::1]"]);

function run(cmd: string[], env: Record<string, string> = {}): number {
  const proc = Bun.spawnSync(cmd, {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: ["inherit", "inherit", "inherit"],
  });
  return proc.exitCode ?? 1;
}

function compose(project: string, files: string[], args: string[], env: Record<string, string> = {}): number {
  return run(["docker", "compose", "-p", project, ...files.flatMap((f) => ["-f", f]), ...args], env);
}

function fail(message: string): never {
  console.error(`\n✖ ${message}\n`);
  process.exit(1);
}

function setupEnvFiles(): void {
  if (run(["bash", "scripts/setup-env.sh"]) !== 0) fail("Could not create the .env files.");
}

function readEnvFile(name: string): Record<string, string> {
  const file = resolve(ROOT, name);
  if (!existsSync(file)) return {};
  const vars: Record<string, string> = {};
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const match = /^\s*([A-Z0-9_]+)\s*=(.*)$/.exec(line);
    if (match) vars[match[1]] = match[2].trim().replace(/^["']|["']$/g, "");
  }
  return vars;
}

/**
 * Every WALLET_API_* setting: the shell wins, then the root .env, then .env.example (so an
 * .env created before a setting existed still gets its default).
 */
function walletApiSettings(): Record<string, string> {
  const example = readEnvFile(".env.example");
  const local = readEnvFile(".env");
  const settings: Record<string, string> = {};
  for (const name of Object.keys(example).filter((n) => n.startsWith("WALLET_API_"))) {
    settings[name] = process.env[name]?.trim() ?? local[name] ?? example[name];
  }
  return settings;
}

function parseUrl(name: string, raw: string): URL {
  try {
    return new URL(raw.replace(/\/+$/, ""));
  } catch {
    fail(`${name} is not a valid URL: "${raw}" (see .env).`);
  }
}

/** The same URL as seen from inside a container: loopback → the docker host. */
function containerUrl(url: URL): string {
  const internal = new URL(url.href);
  if (LOOPBACK_HOSTS.has(internal.hostname)) internal.hostname = "host.docker.internal";
  return internal.href.replace(/\/+$/, "");
}

/** Any HTTP answer means the SQS endpoint is reachable (LocalStack answers on /). */
async function assertSqsIsReachable(endpoint: URL): Promise<void> {
  try {
    await fetch(endpoint.href, { signal: AbortSignal.timeout(5_000) });
  } catch {
    fail(
      [
        `The Wallet API's SQS is not reachable at ${endpoint.href}.`,
        "  • Local: run `bun run start` in ../backend-challenge first (it brings up LocalStack).",
        "  • Otherwise: set WALLET_API_AWS_ENDPOINT_URL in .env (empty on real AWS).",
      ].join("\n"),
    );
  }
}

async function assertWalletApiIsUp(url: URL): Promise<void> {
  const health = `${url.href.replace(/\/+$/, "")}/health/ready`;
  try {
    const res = await fetch(health, { signal: AbortSignal.timeout(5_000) });
    if (res.ok) return;
    fail(`Wallet API answered ${res.status} at ${health}.`);
  } catch {
    fail(
      [
        `Wallet API is not reachable at ${health}.`,
        "  • Local: run `bun run start` in ../backend-challenge first.",
        "  • Otherwise: set WALLET_API_URL in .env to where the API runs.",
      ].join("\n"),
    );
  }
}

function stopOthers(keep: string): void {
  for (const project of ALL_PROJECTS.filter((p) => p !== keep)) {
    compose(project, [BASE_FILE], ["down", "--remove-orphans"]);
  }
}

function printUrls(mode: string): void {
  console.log(`
✔ Crash Game is up (${mode})

  Frontend        http://localhost:4002
  API (Kong)      http://localhost:8000
  Games           http://localhost:3001
  Wallets         http://localhost:3002
  WebSockets      http://localhost:3003
  Keycloak        http://localhost:8080   (player / player123)
  RabbitMQ UI     http://localhost:15672  (admin / admin)
`);
}

async function start(): Promise<void> {
  setupEnvFiles();
  const settings = walletApiSettings();
  const url = parseUrl("WALLET_API_URL", settings.WALLET_API_URL);
  const sqsEndpoint = settings.WALLET_API_AWS_ENDPOINT_URL
    ? parseUrl("WALLET_API_AWS_ENDPOINT_URL", settings.WALLET_API_AWS_ENDPOINT_URL)
    : null;
  await assertWalletApiIsUp(url);
  if (sqsEndpoint) await assertSqsIsReachable(sqsEndpoint);

  stopOthers(START_PROJECT);
  const code = compose(START_PROJECT, [BASE_FILE, REMOTE_WALLETS_FILE], ["up", "-d", "--build", "--wait"], {
    ...settings,
    WALLET_API_INTERNAL_URL: containerUrl(url),
    WALLET_API_INTERNAL_AWS_ENDPOINT_URL: sqsEndpoint ? containerUrl(sqsEndpoint) : "",
  });
  if (code !== 0) fail(`docker compose failed (project ${START_PROJECT}).`);
  printUrls(`wallets → ${url.href.replace(/\/+$/, "")}`);
}

function dev(): void {
  setupEnvFiles();
  stopOthers(DEV_PROJECT);
  const code = compose(DEV_PROJECT, [BASE_FILE], ["up", "-d", "--build", "--wait"]);
  if (code !== 0) fail(`docker compose failed (project ${DEV_PROJECT}).`);
  printUrls("local wallets");
}

function destroy(): void {
  for (const project of ALL_PROJECTS) {
    compose(project, [BASE_FILE], ["down", "--volumes", "--remove-orphans", "--rmi", "local"]);
  }
  console.log("\n✔ Containers, volumes and built images removed (dev and start).\n");
}

const command = process.argv[2];
switch (command) {
  case "start":
    await start();
    break;
  case "dev":
    dev();
    break;
  case "destroy":
    destroy();
    break;
  default:
    fail(`Unknown command "${command ?? ""}". Use: start | dev | destroy.`);
}
