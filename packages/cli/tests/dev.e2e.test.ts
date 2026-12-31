import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "@effect/vitest";
import { createClient } from "samva";

import { runCli, spawnCli } from "./support/run-cli";

const packagesDir = fileURLToPath(new URL("../..", import.meta.url));
const quickstart = await readFile(
  new URL("../../../apps/web/content/docs/developers/index.mdx", import.meta.url),
  "utf8",
);

interface Started {
  readonly url: string;
  readonly apiKey: string;
  readonly hostedAddress: string;
  readonly whatsAppNumber: string;
}

let home: string;
beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "samva-dev-"));
});
afterAll(async () => {
  await rm(home, { recursive: true, force: true });
});

const firstLine = async (child: ChildProcess): Promise<string> => {
  if (child.stdout === null) throw new Error("The process has no stdout");
  for await (const line of createInterface({ input: child.stdout })) return line;
  throw new Error("The process ended without a line of output");
};

/** `samva dev` on a free port, as a script starts it. */
const startDev = async (...args: ReadonlyArray<string>) => {
  const child = spawnCli(["dev", "--port", "0", "--json", ...args], { configHome: home });
  const { data }: { readonly data: Started } = JSON.parse(await firstLine(child));
  return { child, ...data };
};

const exitOf = async (child: ChildProcess): Promise<number | null> => {
  if (child.exitCode !== null) return child.exitCode;
  const [code] = await once(child, "exit");
  return code;
};

describe("samva dev", () => {
  it("prints one start record, serves until Ctrl+C and exits 0", async () => {
    const child = spawnCli(["dev", "--port", "0", "--json"], { configHome: home });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += String(chunk)));
    child.stderr.on("data", (chunk) => (stderr += String(chunk)));
    const envelope = JSON.parse(await firstLine(child));
    expect(envelope).toEqual({
      schemaVersion: 1,
      type: "result",
      command: "dev",
      data: {
        url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/),
        apiKey: "samva_sk_test_local",
        hostedAddress: "samva-dev@mail.samva.test",
        whatsAppNumber: "+12025550100",
      },
    });
    const { url, apiKey }: Started = envelope.data;
    const inbox = await fetch(url);
    expect(inbox.status).toBe(200);
    expect(await inbox.text()).toContain("samva dev</title>");
    const whoami = await fetch(`${url}/v1/whoami`, { headers: { "x-api-key": apiKey } });
    expect(whoami.status).toBe(200);

    // An open event stream must not hold the exit.
    const changes = await fetch(`${url}/_samva/changes`);
    child.kill("SIGINT");
    expect(await exitOf(child)).toBe(0);
    await changes.body?.cancel().catch(() => undefined);
    expect(stdout.trim().split("\n")).toHaveLength(1);
    expect(stderr).toBe("");
    await expect(fetch(url)).rejects.toThrow();
  });

  it("shows a person the URL, the key and a snippet to copy", async () => {
    const child = spawnCli(["dev", "--port", "0"], { configHome: home });
    let stdout = "";
    for await (const chunk of child.stdout) {
      stdout += String(chunk);
      if (stdout.includes("Ctrl+C")) break;
    }
    const [url] = /http:\/\/127\.0\.0\.1:\d+/.exec(stdout) ?? [];
    expect(stdout).toContain(`Local Samva server running at ${url}`);
    expect(stdout).toContain('apiKey: "samva_sk_test_local"');
    expect(stdout).toContain(`baseUrl: "${url}"`);
    expect(stdout).toContain(`Open ${url} in a browser`);
    child.kill("SIGTERM");
    await exitOf(child);
  });

  it("says so when the port is taken", async () => {
    const running = await startDev();
    const port = new URL(running.url).port;
    const second = await runCli(["dev", "--port", port, "--json"], { configHome: home });
    expect(second.code).toBe(1);
    expect(second.stdout).toBe("");
    expect(JSON.parse(second.stderr).message).toContain(`Could not listen on 127.0.0.1:${port}`);
    running.child.kill("SIGINT");
  });
});

/** The quickstart's TypeScript blocks by their title. */
const published = new Map(
  [...quickstart.matchAll(/```typescript title="([^"]+)"\n([\s\S]*?)```/g)].map(
    ([, title = "", code = ""]) => [title, code],
  ),
);

/** A published file with only what the page tells its reader to change, plus the base URL. */
const adapted = (title: string, ...changes: ReadonlyArray<readonly [from: string, to: string]>) => {
  let code = published.get(title);
  for (const [from, to] of changes) {
    if (!code?.includes(from)) throw new Error(`The quickstart's ${title} no longer has ${from}`);
    code = code.replaceAll(from, to);
  }
  if (code === undefined) throw new Error(`The quickstart no longer has ${title}`);
  return code;
};

const baseUrl = [
  "apiKey: process.env.SAMVA_API_KEY!",
  "apiKey: process.env.SAMVA_API_KEY!, baseUrl: process.env.SAMVA_BASE_URL!",
] as const;

/** Runs the page's webhook route as a framework would, and logs what it logs. */
const receiverSource = `
import { readFile } from "node:fs/promises";
import { POST } from "./route.ts";
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    process.env.SAMVA_WEBHOOK_SECRET = await readFile("secret", "utf8");
    return POST(request);
  },
});
console.log(server.url.href);
`;

it("runs the published quickstart against an existing local mailbox", async () => {
  const dir = await mkdtemp(join(home, "quickstart-"));
  await mkdir(join(dir, "node_modules/@samva"), { recursive: true });
  await symlink(join(packagesDir, "sdk"), join(dir, "node_modules/samva"));
  await symlink(join(packagesDir, "webhooks"), join(dir, "node_modules/@samva/webhooks"));
  const write = (name: string, source: string) => writeFile(join(dir, name), source);
  await write("package.json", JSON.stringify({ type: "module" }));

  const samva = await startDev();
  expect(new URL(samva.url).hostname).toBe("127.0.0.1");
  const env: Record<string, string> = {
    SAMVA_API_KEY: samva.apiKey,
    SAMVA_BASE_URL: samva.url,
  };
  const start = (file: string, ...args: ReadonlyArray<string>) => {
    const child = spawn("bun", ["run", "--no-env-file", file, ...args], {
      cwd: dir,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "inherit"],
    });
    onTestFinished(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    });
    return child;
  };
  const run = async (file: string, ...args: ReadonlyArray<string>) => {
    const child = start(file, ...args);
    let stdout = "";
    child.stdout.on("data", (chunk) => (stdout += String(chunk)));
    const [code] = await once(child, "close");
    expect(code, `${file} failed: ${stdout}`).toBe(0);
    return stdout;
  };

  // The reader chooses an existing mailbox in the dashboard before running setup.ts.
  const client = createClient({ apiKey: samva.apiKey, baseUrl: samva.url });
  const mailbox = await client.mailboxes.create({
    name: "Hello",
    endpoint: { channel: "email", address: samva.hostedAddress },
  });
  await write("setup.ts", adapted("setup.ts", baseUrl));
  expect((await run("setup.ts", mailbox.id)).trim()).toBe(`${mailbox.id} ${samva.hostedAddress}`);
  env["SAMVA_MAILBOX_ID"] = mailbox.id;
  env["SAMVA_FROM"] = samva.hostedAddress;
  env["SEND_KEY"] = "quickstart-first-email";

  // Steps 3 and 4: repeat the same keyed send and check the accepted message in a fresh process.
  await write("send.ts", adapted("send.ts", baseUrl));
  const firstSend = (await run("send.ts")).trim();
  expect(firstSend).toMatch(/^Email accepted: msg_\w+$/);
  const sent = firstSend.slice("Email accepted: ".length);
  expect((await run("send.ts")).trim()).toBe(firstSend);
  await write("status.ts", adapted("status.ts", baseUrl));
  expect(await run("status.ts", sent)).toMatch(/^delivered\b/);

  // Step 5: a webhook endpoint on localhost, with the page's own route behind it.
  await write("route.ts", adapted("app/webhooks/samva/route.ts"));
  await write("receiver.ts", receiverSource);
  const receiver = start("receiver.ts");
  const lines = createInterface({ input: receiver.stdout })[Symbol.asyncIterator]();
  const receiverUrl = (await lines.next()).value;
  await write(
    "create-webhook.ts",
    `${adapted("create-webhook.ts", baseUrl, ["https://your-app.example/webhooks/samva", receiverUrl])}
import { writeFile } from "node:fs/promises";
await writeFile("secret", secret);`,
  );
  expect(await run("create-webhook.ts")).toMatch(/Endpoint: wep_/);

  // Step 6: the recipient replies, the route logs it, and the script answers.
  const reply = await fetch(`${samva.url}/_samva/messages/${sent}/reply`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: "I have a question." }),
  });
  expect(reply.status).toBe(200);
  const logged: string = (await lines.next()).value;
  const [received = ""] = /msg_\w+/.exec(logged) ?? [];
  expect(received).toBeTruthy();
  expect(logged).toBe(`Received ${received} in ${mailbox.id}`);
  await write("reply.ts", adapted("reply.ts", baseUrl));
  const first = await run("reply.ts", received);
  expect(first).toMatch(/^Reply \w+ mbxact_\w+/);
  // The page promises that running it twice sends one reply.
  const second = await run("reply.ts", received);
  expect(/mbxact_\w+/.exec(second)?.[0]).toBe(/mbxact_\w+/.exec(first)?.[0]);

  // The simulated reply leaves the original message delivered.
  const message = await fetch(`${samva.url}/v1/messages/${sent}`, {
    headers: { "x-api-key": samva.apiKey },
  });
  expect(await message.json()).toMatchObject({ status: "delivered" });
  samva.child.kill("SIGINT");
});
