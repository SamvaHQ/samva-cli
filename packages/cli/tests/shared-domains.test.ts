// Sharing flags must survive real CLI parsing and the generated SDK's HTTP serialization.
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "@effect/vitest";

import { emailDomainFixture, readyDefaultSender } from "./support/fixtures";
import { createTestServer } from "./support/http-server";
import { runCli } from "./support/run-cli";

const id = "dom_1234567890abcdefgh";
const requests: Array<{ method: string; path: string; body: unknown }> = [];
let home = "";
let apiUrl = "";
const server = createTestServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  requests.push({ method: req.method!, path: req.url!, body: raw ? JSON.parse(raw) : undefined });
  const domain = emailDomainFixture({ shared: true });
  let body: unknown;
  if (req.method === "GET") body = { items: [domain], nextCursor: null };
  else if (req.method === "PATCH" && req.url!.startsWith("/v1/email/senders/"))
    body = { success: true, message: "Sender updated" };
  else if (req.url!.endsWith("/default")) body = readyDefaultSender;
  else if (req.method === "PATCH")
    body = {
      id,
      shared: false,
      openTracking: null,
      clickTracking: null,
      replyTo: null,
      topicId: null,
      footerEnabled: null,
      brandSlug: null,
      mailboxHistory: null,
    };
  else body = { ...domain, verifiedAt: null, dnsRecords: [] };
  res.writeHead(req.method === "POST" && req.url === "/v1/email/domains" ? 201 : 200, {
    "content-type": "application/json",
  });
  res.end(JSON.stringify(body));
});
beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "samva-shared-domains-"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.close();
  await rm(home, { recursive: true, force: true });
});
beforeEach(() => {
  requests.length = 0;
});
const run = (args: string[]) =>
  runCli(["email", ...args], {
    configHome: home,
    env: { SAMVA_API_URL: apiUrl, SAMVA_API_KEY: "sk_test_shared" },
  });

it("previews, sets, and clears sender metadata through the CLI", async () => {
  const senderId = "sender_1234567890123456";
  const args = [
    "senders",
    "update",
    senderId,
    "--reply-to",
    "help@example.com, billing@example.com",
  ];
  const preview = await run([...args, "--dry-run", "--json"]);
  expect(preview.code, preview.stderr).toBe(0);
  expect(JSON.parse(preview.stdout).data).toMatchObject({
    dryRun: true,
    id: senderId,
    replyToEmails: ["help@example.com", "billing@example.com"],
  });
  expect(requests).toEqual([]);

  const updated = await run(args);
  expect(updated.code, updated.stderr).toBe(0);
  const cleared = await run(["senders", "update", senderId, "--name", "", "--reply-to", ""]);
  expect(cleared.code, cleared.stderr).toBe(0);
  expect(requests).toEqual([
    {
      method: "PATCH",
      path: `/v1/email/senders/${senderId}`,
      body: { replyToEmails: ["help@example.com", "billing@example.com"] },
    },
    {
      method: "PATCH",
      path: `/v1/email/senders/${senderId}`,
      body: { name: null, replyToEmails: null },
    },
  ]);
});

describe("sender mailbox history", () => {
  const senderId = "sender_1234567890123456";
  const mailboxId = "mbx_1234567890abcdef";
  const cases: Array<[string[], unknown]> = [
    [
      ["--mailbox-history", "full_history", "--history-mailbox", mailboxId],
      { visibility: "full_history", mailboxId },
    ],
    [
      ["--mailbox-history", "on_reply", "--history-mailbox", mailboxId],
      { visibility: "on_reply", mailboxId },
    ],
    [["--mailbox-history", "off"], { visibility: "off" }],
    [["--mailbox-history", "excluded"], { visibility: "excluded" }],
    [["--mailbox-history", "inherit"], null],
  ];

  it.each(cases)("previews and sends %j as exactly that choice", async (flags, mailboxHistory) => {
    const preview = await run(["senders", "update", senderId, ...flags, "--dry-run", "--json"]);
    expect(preview.code, preview.stderr).toBe(0);
    const data = JSON.parse(preview.stdout).data;
    expect(data).toMatchObject({ dryRun: true, id: senderId });
    expect(data.mailboxHistory).toEqual(mailboxHistory);
    expect(requests).toEqual([]);

    const sent = await run(["senders", "update", senderId, ...flags, "--json"]);
    expect(sent.code, sent.stderr).toBe(0);
    expect(requests).toEqual([
      { method: "PATCH", path: `/v1/email/senders/${senderId}`, body: { mailboxHistory } },
    ]);
  });

  it("omits mailbox history when the flag is absent", async () => {
    const sent = await run(["senders", "update", senderId, "--name", "Support", "--json"]);
    expect(sent.code, sent.stderr).toBe(0);
    expect(requests).toEqual([
      { method: "PATCH", path: `/v1/email/senders/${senderId}`, body: { name: "Support" } },
    ]);
  });

  it("renders the choice in the human dry-run preview", async () => {
    const preview = await run([
      "senders",
      "update",
      senderId,
      "--mailbox-history",
      "on_reply",
      "--history-mailbox",
      mailboxId,
      "--dry-run",
    ]);
    expect(preview.code, preview.stderr).toBe(0);
    expect(preview.stdout).toContain(`on_reply in ${mailboxId}`);
    const inherit = await run([
      "senders",
      "update",
      senderId,
      "--mailbox-history",
      "inherit",
      "--dry-run",
    ]);
    expect(inherit.stdout).toContain("(inherit domain)");
  });

  it.each([
    [["--mailbox-history", "full_history"], "sender_history_mailbox_required"],
    [["--mailbox-history", "on_reply"], "sender_history_mailbox_required"],
    [
      ["--mailbox-history", "off", "--history-mailbox", mailboxId],
      "sender_history_mailbox_unexpected",
    ],
    [
      ["--mailbox-history", "inherit", "--history-mailbox", mailboxId],
      "sender_history_mailbox_unexpected",
    ],
    [["--history-mailbox", mailboxId], "sender_history_mailbox_unexpected"],
    [[], "sender_update_requires_fields"],
    [["--mailbox-history", "always"], "mailbox-history"],
  ])("refuses %j with a usage error before any request", async (flags, reason) => {
    const refused = await run(["senders", "update", senderId, ...flags, "--json"]);
    expect(refused.code).toBe(2);
    expect(refused.stderr).toContain(reason);
    expect(requests).toEqual([]);
  });
});

// The SDK's published OpenAPI document is the contract the flag must mirror: every sender
// visibility is a choice, a variant that requires mailboxId requires --history-mailbox, and
// `inherit` (null) is the only CLI-only spelling.
describe("sender mailbox history parity with the published SDK", () => {
  interface Variant {
    readonly properties: {
      readonly visibility: { readonly $ref?: string; readonly enum?: string[] };
    };
    readonly required: ReadonlyArray<string>;
  }
  const schemas = JSON.parse(
    readFileSync(new URL("openapi.json", import.meta.resolve("samva/package.json")), "utf8"),
  ).components.schemas;
  const variants = (schemas.SenderMailboxHistoryChoice.anyOf as Variant[]).flatMap((variant) => {
    const { $ref, enum: literals } = variant.properties.visibility;
    const visibilities: string[] = $ref
      ? schemas[$ref.replace("#/components/schemas/", "")].enum
      : literals!;
    return visibilities.map((visibility) => ({
      visibility,
      named: variant.required.includes("mailboxId"),
    }));
  });
  const senderId = "sender_1234567890123456";
  const mailboxId = "mbx_1234567890abcdef";

  it("offers exactly the contract's visibilities plus inherit", async () => {
    const help = await run(["senders", "update", "--help", "--json"]);
    expect(help.code, help.stderr).toBe(0);
    const flag = JSON.parse(help.stdout).data.flags.find(
      (candidate: { name: string }) => candidate.name === "mailbox-history",
    );
    const choices = [...variants.map(({ visibility }) => visibility), "inherit"];
    expect(flag.description).toContain(`(choices: ${choices.join(", ")})`);
  });

  it.each(variants)("sends $visibility in the contract's shape", async ({ visibility, named }) => {
    const flags = ["senders", "update", senderId, "--mailbox-history", visibility, "--json"];
    const bare = await run(flags);
    const withMailbox = await run([...flags, "--history-mailbox", mailboxId]);
    const [accepted, refused] = named ? [withMailbox, bare] : [bare, withMailbox];
    expect(accepted.code, accepted.stderr).toBe(0);
    expect(refused.code).toBe(2);
    expect(refused.stderr).toContain(
      named ? "sender_history_mailbox_required" : "sender_history_mailbox_unexpected",
    );
    expect(requests).toEqual([
      {
        method: "PATCH",
        path: `/v1/email/senders/${senderId}`,
        body: { mailboxHistory: named ? { visibility, mailboxId } : { visibility } },
      },
    ]);
  });
});

describe("shared domains", () => {
  it("creates, filters and unshares through the API", async () => {
    for (const args of [
      ["domains", "add", "--domain", "example.com", "--shared", "--json"],
      ["domains", "list", "--shared", "true", "--json"],
      ["domains", "update", id, "--shared", "false", "--json"],
    ]) {
      const result = await run(args);
      expect(result.code, result.stderr).toBe(0);
    }
    expect(requests).toEqual([
      { method: "POST", path: "/v1/email/domains", body: { domain: "example.com", shared: true } },
      { method: "GET", path: "/v1/email/domains?shared=true", body: undefined },
      { method: "PATCH", path: `/v1/email/domains/${id}/config`, body: { shared: false } },
    ]);
  });
  it("previews sharing without requesting and refuses a namespaced shared domain", async () => {
    const preview = await run([
      "domains",
      "add",
      "--domain",
      "example.com",
      "--shared",
      "--dry-run",
      "--json",
    ]);
    expect(preview.code, preview.stderr).toBe(0);
    expect(JSON.parse(preview.stdout).data).toMatchObject({ shared: true, dryRun: true });
    const refused = await run([
      "domains",
      "add",
      "--domain",
      "example.com",
      "--shared",
      "--namespace",
      "ns_1234567890123456",
      "--json",
    ]);
    expect(refused.code).toBe(2);
    expect(refused.stderr).toContain("shared_namespace_conflict");
    expect(requests).toEqual([]);
  });
  it("sets the credential scope's default with an empty selection payload", async () => {
    const result = await run(["senders", "set-default", "sender_1234567890123456", "--json"]);
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).data).toEqual(readyDefaultSender);
    expect(requests).toEqual([
      {
        method: "POST",
        path: "/v1/email/senders/sender_1234567890123456/default",
        body: {},
      },
    ]);
  });
  it("selects a namespace's shared default sender", async () => {
    const result = await run([
      "senders",
      "set-default",
      "sender_1234567890123456",
      "--namespace",
      "ns_1234567890123456",
      "--json",
    ]);
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).data).toEqual(readyDefaultSender);
    expect(requests).toEqual([
      {
        method: "POST",
        path: "/v1/email/senders/sender_1234567890123456/default",
        body: { namespaceId: "ns_1234567890123456" },
      },
    ]);
  });
});
