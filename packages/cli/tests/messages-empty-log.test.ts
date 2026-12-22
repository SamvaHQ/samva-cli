// An empty organization message log must not read as "no such mail": the mail can sit in a mailbox.
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "@effect/vitest";

import { mailboxId, thread } from "./mailboxes-fixture";
import { createTestServer } from "./support/http-server";
import { runCli } from "./support/run-cli";

const receipt = {
  ...thread,
  subject: "Your receipt from Acme",
  mailbox: { id: mailboxId, address: "owner@example.com", kind: "personal" },
};
const emptyPage = { items: [], nextCursor: null };
const summary = {
  id: "msg_1234567890123456",
  channel: "email",
  direction: "inbound",
  status: "delivered",
  from: "billing@acme.test",
  to: ["owner@example.com"],
  subject: "Hello",
  waitReason: null,
  createdAt: "2026-12-01T00:00:00.000Z",
};
/** Log pages by cursor, with the first page under "". */
let log: Record<string, unknown> = {};
let missing: Record<string, string> = {};
let configHome = "";
let apiUrl = "";
const server = createTestServer(async (request, response) => {
  request.resume();
  const url = new URL(request.url!, "http://localhost");
  const reply = (status: number, body: unknown) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  };
  if (url.pathname === "/v1/messages")
    return reply(200, log[url.searchParams.get("cursor") ?? ""] ?? emptyPage);
  if (url.pathname === "/v1/mailboxes/threads")
    return reply(
      200,
      url.searchParams.get("q") === "receipt" ? { items: [receipt], nextCursor: null } : emptyPage,
    );
  const id = url.pathname.split("/")[3] ?? "";
  return reply(404, {
    _tag: "ResourceNotFoundError",
    resource: missing[id] ?? "Message",
    id,
    message: `Message '${id}' not found, or this credential cannot reach it.`,
  });
});
beforeAll(async () => {
  configHome = await mkdtemp(join(tmpdir(), "samva-messages-empty-log-"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.close();
  await rm(configHome, { recursive: true, force: true });
});
beforeEach(() => {
  log = {};
  missing = {};
});

const run = (args: ReadonlyArray<string>) =>
  runCli(args, {
    configHome,
    env: { SAMVA_API_URL: apiUrl, SAMVA_API_KEY: "sk_test_messages_empty_log" },
  });

describe("an empty organization message log", () => {
  it("names the search that finds the receipt", async () => {
    const empty = await run(["messages", "list"]);
    expect(empty).toMatchObject({ code: 0, stderr: "" });
    expect(empty.stdout).toContain("samva mailboxes all-threads --query <text>");
    const found = await run(["mailboxes", "all-threads", "--query", "receipt", "--json"]);
    expect(found.code, found.stderr).toBe(0);
    expect(JSON.parse(found.stdout).data.items).toMatchObject([
      { subject: "Your receipt from Acme", mailbox: { id: mailboxId } },
    ]);
  });

  it.each([
    ["--json", ["--json"], emptyPage],
    ["--all --jsonl", ["--all", "--jsonl"], undefined],
    ["an inbound sender filter", ["--from", "billing@acme.test", "--json"], emptyPage],
  ])("warns once on stderr under %s and leaves stdout alone", async (_name, flags, data) => {
    const result = await run(["messages", "list", ...flags]);
    expect(result.code).toBe(0);
    expect(result.stdout === "" ? undefined : JSON.parse(result.stdout).data).toEqual(data);
    expect(JSON.parse(result.stderr)).toEqual({
      schemaVersion: 1,
      type: "warning",
      command: "messages.list",
      reason: "organization_log_empty",
      message: expect.stringContaining("samva mailboxes all-threads --query <text>"),
    });
  });

  it.each([
    ["a status filter", ["--status", "failed", "--json"]],
    ["an outbound filter", ["--direction", "outbound", "--all", "--jsonl"]],
    ["a resumed page", ["--cursor", "page_2", "--json"]],
    ["a bounded stream", ["--jsonl"]],
    ["--quiet", ["--quiet"]],
  ])("stays quiet on stderr for %s", async (_name, flags) => {
    expect(await run(["messages", "list", ...flags])).toMatchObject({ code: 0, stderr: "" });
  });

  it("judges an --all traversal by every page, not the first or last", async () => {
    log = {
      "": { items: [summary], nextCursor: "page_2" },
      page_2: emptyPage,
    };
    const found = await run(["messages", "list", "--all", "--jsonl"]);
    expect(found).toMatchObject({ code: 0, stderr: "" });
    log = {
      "": { items: [], nextCursor: "page_2" },
      page_2: { items: [summary], nextCursor: null },
    };
    const late = await run(["messages", "list", "--all", "--jsonl"]);
    expect(late).toMatchObject({ code: 0, stderr: "" });
    expect(JSON.parse(late.stdout).data.id).toBe(summary.id);
  });

  it("omits the mailbox pointer from human output when the filter asks about sends", async () => {
    const result = await run(["messages", "list", "--status", "failed"]);
    expect(result.stdout).toContain("No matching messages in the organization log.");
    expect(result.stdout).not.toContain("all-threads");
  });
});

it("gives the same recovery step whichever resource name a missing message carries", async () => {
  missing = { msg_aaaaaaaaaaaaaaaa: "Message", msg_bbbbbbbbbbbbbbbb: "EmailMessage" };
  const steps = await Promise.all(
    Object.keys(missing).map(async (id) => {
      const result = await run(["messages", "get", id, "--json"]);
      expect(result.code).toBe(1);
      return JSON.parse(result.stderr).next;
    }),
  );
  expect(steps[0]).toContain("samva mailboxes read <mailbox-id> <message-id>");
  expect(steps[1]).toBe(steps[0]);
});
