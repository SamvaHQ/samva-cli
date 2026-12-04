import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest";
import { Cursor } from "@samva/core/shared/cursor";
import { Predicate, Schema } from "effect";

import { createTestServer } from "./support/http-server";
import { runCli } from "./support/run-cli";

// Never called: puts the spawned entry in this file's import graph for `vitest --changed`.
void (() => import("./oauth-runner.ts"));
void (() => import("./support/tty-runner.ts"));

const runner = fileURLToPath(new URL("./oauth-runner.ts", import.meta.url));
const mailboxId = "mbx_1234567890123456";
const messageId = "msg_1234567890123456";
const threadId = "thread_1234567890123456";
const draftId = "mdraft_1234567890123456";
const mailUrl = `https://samva.dev/mail/acme/${mailboxId}?thread=${threadId}`;
const whoami = {
  organization: {
    id: "org_1234567890123456",
    slug: "acme",
    name: "Acme",
    hostedMailDomain: "acme.samva.email",
  },
  credential: {
    type: "user",
    user: { id: "user_123", name: "Owner", email: "owner@example.com" },
    role: "owner",
  },
};
const actionId = "mbxact_1234567890123456";
const date = "2026-10-06T00:00:00.000Z";
const emailDraft = {
  id: draftId,
  channel: "email",
  threadId: null,
  inReplyToMessageId: null,
  state: "saved",
  lockedByActionId: null,
  to: ["you@example.com"],
  subject: "Hello",
  createdAt: date,
  updatedAt: date,
  revision: 1,
  endpointId: null,
  cc: [],
  bcc: [],
  replyTo: [],
  html: null,
  text: "Hi",
  attachments: [],
};
const reviewRound = 2;
const endpoint = {
  id: "mbxep_1234567890123456",
  channel: "email",
  address: "support@acme.samva.email",
  source: "samvaHosted",
  sendingStatus: "pending",
  domainId: null,
  displayName: null,
  default: true,
};
const summary = {
  id: mailboxId,
  kind: "shared",
  owner: null,
  namespaceId: null,
  slug: "support",
  name: "Support",
  status: "active",
  primaryAddress: "support@acme.samva.email",
  sendingStatus: "pending",
  createdAt: date,
};
const mailbox = {
  ...summary,
  description: null,
  metadata: {},
  endpoints: [endpoint],
  updatedAt: date,
};
const message = {
  id: messageId,
  channel: "email",
  threadId,
  conversationId: "conv_1234567890123456",
  direction: "inbound",
  from: { address: "sender@example.com" },
  recipients: [{ kind: "to", address: "support@example.com" }],
  replyTo: ["reply@example.com"],
  subject: "Invoice",
  text: "Full body with quote",
  replyText: "New text",
  headers: { messageId: "<external@example.com>", inReplyTo: null, references: [] },
  authentication: { spf: "pass", dkim: "fail", dmarc: "pass" },
  attachments: [
    {
      id: "att_1234567890123456",
      filename: "invoice.pdf",
      contentType: "application/pdf",
      size: 1234,
      isInline: false,
    },
  ],
  sentBy: { kind: "user", id: "user_123", displayName: "Reviewer" },
  occurredAt: date,
};
const replyTargetSummary = {
  id: messageId,
  channel: message.channel,
  direction: message.direction,
  from: message.from,
  to: ["support@example.com"],
  subject: message.subject,
  preview: message.replyText,
  hasAttachments: true,
  occurredAt: date,
};
const held = {
  id: messageId,
  disposition: "quarantined",
  reason: "spam",
  source: "receipt",
  from: { address: "sender@example.com", name: null },
  subject: "Invoice",
  receivedAt: date,
  heldAt: date,
  releasedAt: date,
  threadId,
  discardedAt: null,
};
const discarded = { ...held, releasedAt: null, threadId: null, discardedAt: date };
const thread = {
  id: threadId,
  channel: "email",
  endpointId: endpoint.id,
  deliveredTo: "support+billing@example.test",
  subject: "Invoice",
  preview: "New text",
  from: { address: "sender@example.com", displayName: null },
  messageCount: 1,
  hasAttachments: false,
  hasDraft: false,
  folder: "inbox",
  priority: "normal",
  labels: [],
  read: false,
  starred: false,
  snoozedUntil: null,
  doneAt: null,
  closedAt: null,
  closedBy: null,
  lastActivityAt: date,
};
const receipt = (
  state: "accepted" | "completed" | "approvalRequired" | "queued" | "notSent" | "uncertain",
) => ({
  actionId,
  messageId: state === "accepted" || state === "completed" ? messageId : null,
  draftId: null,
  threadId,
  state,
  acceptedAt: state === "accepted" || state === "completed" ? date : null,
  executeUntil: null,
  retryAt: null,
  problem: null,
  retryEligible: false,
  decision: null,
  updatedAt: date,
  waitReason: null,
  reviewExpectedAt: null,
  skippedRecipients: [],
  createdAt: date,
});
const cursorAt = (id: string) =>
  Schema.encodeSync(Cursor)({ at: "2026-10-06T00:00:00.000000Z", id });
const action = {
  id: actionId,
  type: "sendMessage",
  state: "approvalRequired",
  source: "humanUi",
  proposedBy: { kind: "user", id: "user_proposer", displayName: "Proposer" },
  threadId,
  draftId: null,
  decision: {
    id: "pdec_1234567890123456",
    reviewRound,
    requirement: "person",
    decider: "person",
    outcome: "hold",
    reason: "Review first",
    scopes: [{ kind: "mailbox", id: mailboxId }],
  },
  send: receipt("approvalRequired"),
  intent: null,
  resolution: null,
  alwaysAllow: { by: "admin", allowed: true },
  createdAt: date,
  updatedAt: date,
};
const newScenarios = [
  {
    args: ["get", mailboxId],
    response: mailbox,
    method: "GET",
    path: `/v1/mailboxes/${mailboxId}`,
    human: "Endpoints:",
  },
  {
    args: ["update", mailboxId, "--data", '{"name":"Support"}'],
    response: mailbox,
    method: "PATCH",
    path: `/v1/mailboxes/${mailboxId}`,
    human: "Support",
  },
  {
    args: ["pause", mailboxId],
    response: { ...mailbox, status: "paused" },
    method: "POST",
    path: `/v1/mailboxes/${mailboxId}/pause`,
    human: "paused",
  },
  {
    args: ["resume", mailboxId],
    response: mailbox,
    method: "POST",
    path: `/v1/mailboxes/${mailboxId}/resume`,
    human: "active",
  },
  {
    args: ["actions", "list", mailboxId],
    response: { items: [action], nextCursor: null },
    method: "GET",
    path: `/v1/mailboxes/${mailboxId}/actions`,
    human: "Review first",
  },
  {
    args: [
      "actions",
      "approve",
      mailboxId,
      actionId,
      "--review-round",
      String(reviewRound),
      "--yes",
    ],
    response: { ...action, state: "accepted", send: receipt("accepted") },
    method: "POST",
    path: `/v1/mailboxes/${mailboxId}/actions/${actionId}/approve`,
    human: "accepted",
  },
  {
    args: [
      "actions",
      "deny",
      mailboxId,
      actionId,
      "--review-round",
      String(reviewRound),
      "--reason",
      "Wrong recipient",
      "--yes",
    ],
    response: {
      ...action,
      state: "notSent",
      send: receipt("notSent"),
      resolution: {
        outcome: "denied",
        actor: { kind: "user", id: "user_approver", displayName: "Approver", source: "humanUi" },
        resolvedAt: date,
        reason: "Wrong recipient",
      },
    },
    method: "POST",
    path: `/v1/mailboxes/${mailboxId}/actions/${actionId}/deny`,
    human: "Resolution: denied by Approver — user user_approver (humanUi)",
  },
];
const scenarios = [
  {
    args: [
      "all-threads",
      "--mailbox-id",
      mailboxId,
      "--mailbox-id",
      "mbx_aaaaaaaaaaaaaaaa",
      "--kind",
      "shared",
      "--state",
      "active",
    ],
    response: {
      items: [
        { ...thread, mailbox: { id: mailboxId, address: "support@example.com", kind: "shared" } },
      ],
      nextCursor: null,
    },
    status: 200,
    method: "GET",
    path: "/v1/mailboxes/threads?mailboxId=mbx_1234567890123456&mailboxId=mbx_aaaaaaaaaaaaaaaa&kind=shared&state=active",
    human: "support@example.com",
  },
  {
    args: ["needs-you"],
    response: {
      items: [
        {
          type: "quarantinedMessage",
          id: messageId,
          mailbox: { id: mailboxId, address: "support@example.com", kind: "shared" },
          reason: "spam",
          source: "receipt",
          heldAt: date,
        },
      ],
      nextCursor: null,
      counts: { heldActions: 0, quarantinedMessages: 1, total: 1 },
    },
    status: 200,
    method: "GET",
    path: "/v1/mailboxes/needs-you",
    human: "quarantinedMessage",
  },
  {
    args: ["thread-update", mailboxId, threadId, "--data", '{"done":true,"closed":true}'],
    response: {
      id: threadId,
      folder: "inbox",
      priority: "normal",
      labels: [],
      read: false,
      starred: false,
      snoozedUntil: null,
      doneAt: date,
      closedAt: date,
      closedBy: { kind: "user", id: "reviewer" },
    },
    status: 200,
    method: "PATCH",
    path: `/v1/mailboxes/${mailboxId}/threads/${threadId}`,
    human: "doneAt",
  },
  {
    args: ["actions", "get", mailboxId, actionId],
    response: {
      id: actionId,
      type: "sendMessage",
      state: "uncertain",
      source: "externalApi",
      proposedBy: { kind: "apiKey", id: "key" },
      threadId,
      draftId: null,
      decision: null,
      resolution: null,
      alwaysAllow: null,
      createdAt: date,
      updatedAt: date,
      send: receipt("uncertain"),
      intent: null,
    },
    status: 200,
    method: "GET",
    path: `/v1/mailboxes/${mailboxId}/actions/${actionId}`,
    human: "uncertain",
  },

  {
    args: ["actions", "cancel", mailboxId, actionId],
    response: receipt("notSent"),
    status: 202,
    method: "POST",
    path: `/v1/mailboxes/${mailboxId}/actions/${actionId}/cancel`,
    human: "notSent",
  },
  {
    args: ["actions", "retry", mailboxId, actionId],
    response: receipt("queued"),
    status: 202,
    method: "POST",
    path: `/v1/mailboxes/${mailboxId}/actions/${actionId}/retry`,
    human: "queued",
  },

  {
    args: ["create", "--address", "support@example.com", "--name", "Support"],
    response: mailbox,
    status: 201,
    method: "POST",
    path: "/v1/mailboxes",
    human: "Support",
  },
  {
    args: ["threads", mailboxId],
    response: { items: [thread], nextCursor: null },
    status: 200,
    method: "GET",
    path: `/v1/mailboxes/${mailboxId}/threads`,
    human: "Invoice",
  },
  {
    args: ["read", mailboxId, messageId],
    response: message,
    status: 200,
    method: "GET",
    path: `/v1/mailboxes/${mailboxId}/messages/${messageId}`,
    human: "New text",
  },
  {
    args: ["send", mailboxId, "--to", "a@example.com", "--subject", "Hello", "--text", "Hi"],
    response: receipt("accepted"),
    status: 202,
    method: "POST",
    path: `/v1/mailboxes/${mailboxId}/messages`,
    human: messageId,
  },
  {
    args: ["reply", mailboxId, messageId, "--text", "Hi"],
    response: receipt("approvalRequired"),
    status: 202,
    method: "POST",
    path: `/v1/mailboxes/${mailboxId}/messages/${messageId}/reply`,
    human: "approvalRequired",
  },
  {
    args: ["send", mailboxId, "--to", "a@example.com", "--subject", "Hi", "--text", "Hi"],
    response: {
      ...receipt("accepted"),
      skippedRecipients: [
        { address: "gone@example.com", reason: "bounce" },
        {
          address: "optout@example.com",
          reason: "topic-unsubscribe",
          topicId: "tpc_1234567890123456",
        },
      ],
    },
    status: 202,
    method: "POST",
    path: `/v1/mailboxes/${mailboxId}/messages`,
    human: "optout@example.com",
  },
  {
    args: ["reply", mailboxId, messageId, "--text", "Hi"],
    response: {
      ...receipt("accepted"),
      skippedRecipients: [{ address: "gone@example.com", reason: "complaint" }],
    },
    status: 202,
    method: "POST",
    path: `/v1/mailboxes/${mailboxId}/messages/${messageId}/reply`,
    human: "complaint",
  },
  {
    args: ["spam", "list", mailboxId],
    response: { items: [held], nextCursor: null },
    status: 200,
    method: "GET",
    path: `/v1/mailboxes/${mailboxId}/spam/held`,
    human: "quarantined",
  },
];
interface RequestRecord {
  method: string;
  path: string;
  headers: import("node:http").IncomingHttpHeaders;
  body: unknown;
}
let requests: RequestRecord[] = [];
let responses: Array<{ status: number; body?: unknown }> = [];
/** What a GET of the replied-to message answers, outside the scripted responses, when set. */
let repliedMessage: unknown;
let peeks = 0;
let identityRequests: RequestRecord[] = [];
const repliedMessagePath = `/v1/mailboxes/${mailboxId}/messages/${messageId}`;
let home: string;
let apiUrl: string;
const server = createTestServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  if (req.method === "GET" && req.url === "/v1/whoami") {
    identityRequests.push({
      method: req.method,
      path: req.url,
      headers: req.headers,
      body: undefined,
    });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(whoami));
    return;
  }
  if (repliedMessage !== undefined && req.method === "GET" && req.url === repliedMessagePath) {
    peeks += 1;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(repliedMessage));
    return;
  }
  requests.push({
    method: req.method!,
    path: req.url!,
    headers: req.headers,
    body: raw ? JSON.parse(raw) : undefined,
  });
  const response = responses.shift();
  res.writeHead(response?.status ?? 500, { "content-type": "application/json" });
  res.end(response?.body === undefined ? "" : JSON.stringify(response.body));
});
beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "samva-mailboxes-"));
  await mkdir(join(home, "samva"));
  await writeFile(
    join(home, "samva", "config.json"),
    JSON.stringify({
      version: 2,
      profiles: { default: { credentialIdentity: "oauth", orgSlug: "acme" } },
    }),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const serverAddress = server.address();
  if (!serverAddress || typeof serverAddress === "string") throw new Error("Missing HTTP port");
  apiUrl = `http://127.0.0.1:${serverAddress.port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  await rm(home, { recursive: true });
});
const run = async (args: string[], body: unknown, status?: number, oauth = false, attempts = 1) => {
  requests = [];
  peeks = 0;
  identityRequests = [];
  repliedMessage = args[0] === "reply" ? message : undefined;
  const responseStatus = status ?? (Predicate.isObject(body) && "actionId" in body ? 202 : 200);
  responses = Array.from({ length: attempts }, () => ({ body, status: responseStatus }));
  return runCli(["--no-env-file", runner, "mailboxes", ...args], {
    executable: "bun",
    configHome: home,
    env: { SAMVA_API_URL: apiUrl, ...(oauth ? {} : { SAMVA_API_KEY: "sk_test_mailbox" }) },
  });
};
const assertRequest = (method: string, path: string, oauth = false) => {
  expect(requests).toHaveLength(1);
  expect(requests[0]?.method).toBe(method);
  expect(requests[0]?.path).toBe(path);
  expect(requests[0]?.headers["x-samva-client"]).toMatch(/^cli\//);
  if (oauth) {
    expect(requests[0]?.headers.authorization).toBe("Bearer oauth-test-token");
    expect(requests[0]?.headers["x-org-slug"]).toBe("acme");
    expect(requests[0]?.headers["x-api-key"]).toBeUndefined();
  } else {
    expect(requests[0]?.headers["x-api-key"]).toBe("sk_test_mailbox");
    expect(requests[0]?.headers.authorization).toBeUndefined();
    expect(requests[0]?.headers["x-org-slug"]).toBeUndefined();
  }
};
describe("mailbox command HTTP contracts", () => {
  it("requires confirmation and sends one request for permanent Trash and Spam operations", async () => {
    const remove = ["threads", "delete", mailboxId, threadId];
    const empty = ["trash", "empty", mailboxId];
    const emptySpam = ["spam", "empty", mailboxId];
    for (const args of [remove, empty, emptySpam]) {
      const refused = await run([...args, "--json"], undefined);
      expect(refused.code).not.toBe(0);
      expect(refused.stderr).toContain("--yes");
      expect(requests).toEqual([]);
      const preview = await run([...args, "--dry-run", "--json"], undefined);
      expect(preview.code, preview.stderr).toBe(0);
      expect(requests).toEqual([]);
    }
    const deleted = await run([...remove, "--yes", "--json"], { success: true });
    expect(deleted.code, deleted.stderr).toBe(0);
    assertRequest("DELETE", `/v1/mailboxes/${mailboxId}/threads/${threadId}`);
    const emptied = await run([...empty, "--yes", "--json"], { count: 3 }, 202);
    expect(emptied.code, emptied.stderr).toBe(0);
    expect(JSON.parse(emptied.stdout)).toEqual({ count: 3 });
    assertRequest("POST", `/v1/mailboxes/${mailboxId}/trash/empty`);
    const cleared = await run([...emptySpam, "--yes", "--json"], { count: 1 }, 202);
    expect(cleared.code, cleared.stderr).toBe(0);
    expect(JSON.parse(cleared.stdout)).toEqual({ count: 1 });
    assertRequest("POST", `/v1/mailboxes/${mailboxId}/spam/empty`);
  });

  for (const verb of ["approve", "deny"]) {
    for (const invalid of [
      [],
      ["--review-round", "0"],
      ["--review-round", "-1"],
      ["--review-round", "1.5"],
    ]) {
      it(`rejects ${verb} without a positive integer review round: ${invalid.join(" ") || "missing"}`, async () => {
        const result = await run(
          ["actions", verb, mailboxId, actionId, ...invalid, "--yes", "--json"],
          undefined,
        );
        expect(result.code).toBe(2);
        expect(requests).toEqual([]);
        expect(result.stderr).toContain("review-round");
      });
    }
    it(`forwards the observed ${verb} round once when the API refuses a changed hold`, async () => {
      const result = await run(
        [
          "actions",
          verb,
          mailboxId,
          actionId,
          "--review-round",
          String(reviewRound),
          "--yes",
          "--json",
        ],
        {
          _tag: "ConflictError",
          resource: "MailboxAction",
          id: actionId,
          message: "This review changed. Read the current action before deciding it.",
        },
        409,
      );
      expect(result.code).toBe(1);
      assertRequest("POST", `/v1/mailboxes/${mailboxId}/actions/${actionId}/${verb}`);
      expect(requests[0]?.body).toMatchObject({ reviewRound });
      expect(result.stderr).toContain("This review changed");
    });
  }
  it("prints the observed round on a held send receipt", async () => {
    const result = await run(
      ["send", mailboxId, "--to", "a@example.com", "--subject", "Hello", "--text", "Hi"],
      { ...receipt("approvalRequired"), decision: action.decision },
    );
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toMatch(new RegExp(`Review round\\s+${reviewRound}`));
  });
  it("approves reviewed text and previews the same edit without a request", async () => {
    const args = [
      "actions",
      "approve",
      mailboxId,
      actionId,
      "--review-round",
      String(reviewRound),
      "--edit-text",
      "Reviewed reply",
      "--yes",
    ];
    const result = await run(args, { ...action, state: "accepted", send: receipt("accepted") });
    expect(result.code, result.stderr).toBe(0);
    expect(requests[0]?.body).toEqual({ reviewRound, edits: { text: "Reviewed reply" } });
    const preview = await run([...args, "--dry-run", "--json"], undefined);
    expect(preview.code, preview.stderr).toBe(0);
    expect(JSON.parse(preview.stdout)).toMatchObject({
      reviewRound,
      edits: { text: "Reviewed reply" },
    });
    expect(requests).toEqual([]);
  });
  it("approves and always allows with a matching dry-run payload", async () => {
    const args = [
      "actions",
      "approve",
      mailboxId,
      actionId,
      "--review-round",
      String(reviewRound),
      "--always",
      "--yes",
    ];
    const result = await run(args, { ...action, state: "accepted", send: receipt("accepted") });
    expect(result.code, result.stderr).toBe(0);
    expect(requests[0]?.body).toEqual({ reviewRound, always: true });
    const preview = await run([...args, "--dry-run", "--json"], undefined);
    expect(preview.code, preview.stderr).toBe(0);
    expect(JSON.parse(preview.stdout)).toMatchObject({ reviewRound, always: true });
    expect(requests).toEqual([]);
  });
  it("includes held tool calls and their decision in human and JSON needs-you output", async () => {
    const tool = {
      name: "google_calendar.create_event",
      argumentsHash: "a".repeat(64),
      arguments: { title: "Reviewed booking" },
    };
    const item = {
      type: "heldAction",
      actionType: "toolCall",
      id: actionId,
      mailbox: { id: mailboxId, address: "support@example.com", kind: "shared" },
      threadId,
      draftId: null,
      proposedBy: action.proposedBy,
      source: action.source,
      alwaysAllow: { by: "admin", allowed: true },
      createdAt: date,
      tool,
      intent: null,
      decision: {
        ...action.decision,
        subject: { kind: "apiKey", id: "key_1234567890123456" },
        action: {
          kind: "toolCall",
          effect: "write",
          resource: { mailboxId, tool: tool.name },
          args: tool.arguments,
          facts: {},
        },
      },
    };
    const page = {
      items: [item],
      nextCursor: null,
      counts: { heldActions: 1, quarantinedMessages: 0, total: 1 },
    };
    const human = await run(["needs-you"], page);
    expect(human.code, human.stderr).toBe(0);
    for (const value of ["toolCall", "person", "Review first", tool.name, "Reviewed booking"])
      expect(human.stdout).toContain(value);
    expect(human.stdout).toMatch(new RegExp(`Review round\\s+${reviewRound}`));
    const machine = await run(["needs-you", "--json"], page);
    expect(machine.code, machine.stderr).toBe(0);
    expect(JSON.parse(machine.stdout)).toEqual(page);
  });
  it("validates and previews a thread and reminder patch without calling the API", async () => {
    const preview = await run(
      [
        "thread-update",
        mailboxId,
        threadId,
        "--data",
        '{"done":false,"closed":false,"snoozedUntil":"2030-01-01T00:00:00.000Z","ifNoReply":true}',
        "--dry-run",
        "--json",
      ],
      {},
    );
    expect(preview.code, preview.stderr).toBe(0);
    expect(requests).toHaveLength(0);
    expect(JSON.parse(preview.stdout)).toMatchObject({
      dryRun: true,
      action: "mailboxes.thread-update",
      id: mailboxId,
      threadId,
      request: {
        done: false,
        closed: false,
        snoozedUntil: "2030-01-01T00:00:00.000Z",
        ifNoReply: true,
      },
    });
    const invalid = await run(
      ["thread-update", mailboxId, threadId, "--data", '{"done":"yes"}', "--json"],
      {},
    );
    expect(invalid.code).not.toBe(0);
    expect(requests).toHaveLength(0);
    expect(invalid.stderr).toContain("mailbox_thread_update_invalid");
  });

  for (const scenario of [
    ...scenarios,
    ...newScenarios.map((item) => ({ ...item, status: 200 })),
  ]) {
    it(`forwards OAuth credentials for ${scenario.args.join(" ")}`, async () => {
      const result = await run(
        [...scenario.args, "--json"],
        scenario.response,
        scenario.status,
        true,
      );
      expect(result.code, result.stderr).toBe(0);
      assertRequest(scenario.method, scenario.path, true);
      if (scenario.args[0] === "thread-update")
        expect(requests[0]?.body).toEqual({ done: true, closed: true });
      expect(JSON.parse(result.stdout)).toEqual(
        scenario.args[0] === "read" ? { ...message, url: mailUrl } : scenario.response,
      );
    });
    it(`renders human output for ${scenario.args.join(" ")}`, async () => {
      const result = await run(scenario.args, scenario.response, scenario.status, true);
      expect(result.code, result.stderr).toBe(0);
      expect(result.stdout).toContain(scenario.human);
      expect(result.stderr).toBe("");
    });
  }
  for (const scenario of newScenarios) {
    it(`keeps API key denial guidance for ${scenario.args.slice(0, 2).join(" ")}`, async () => {
      const result = await run(
        [...scenario.args, "--json"],
        { _tag: "ForbiddenError", message: "Missing authority" },
        403,
      );
      expect(result.code, result.stderr).toBe(4);
      assertRequest(scenario.method, scenario.path);
      const error = JSON.parse(result.stderr);
      expect(error).toMatchObject({ reason: "ForbiddenError", status: 403 });
      expect(error.next).toContain(
        scenario.args[0] === "actions" && scenario.args[1] !== "list"
          ? "samva login"
          : "Follow the next step the message ends with",
      );
      expect(result.stdout).toBe("");
    });
  }
  for (const refusal of [
    {
      body: { _tag: "RateLimitedError", message: "Too many sends", retryAfterSeconds: 17 },
      status: 429,
      exit: 1,
      next: "Wait 17 seconds before retrying.",
    },
    {
      body: {
        _tag: "SenderNotReadyError",
        message: "Sender is getting ready",
        sender: "support@acme.samva.email",
        retryAfterSeconds: 23,
      },
      status: 503,
      exit: 1,
      next: "Wait 23 seconds before retrying.",
    },
    {
      body: {
        _tag: "SenderNotReadyError",
        message: "Sender is getting ready",
        sender: "support@acme.samva.email",
      },
      status: 503,
      exit: 1,
      next: "Wait for the sending identity to be ready before retrying.",
    },
    {
      body: {
        _tag: "OnboardingReviewRequiredError",
        message: "Review required",
        code: "review_required",
        stage: "manual_review",
        decision: "undecided",
        nextAction: "wait_for_review",
      },
      status: 403,
      exit: 4,
      next: "Wait for the review to approve it, then send again. Run samva email review status to follow the review.",
    },
  ]) {
    for (const args of [
      ["send", mailboxId, "--to", "a@example.com", "--subject", "Hello", "--text", "Hi"],
      ["actions", "approve", mailboxId, actionId, "--review-round", String(reviewRound), "--yes"],
    ]) {
      it(`preserves ${refusal.body._tag} recovery fields for ${args[0]} with ${refusal.next}`, async () => {
        const attempts =
          args[0] === "send" &&
          (refusal.body._tag === "RateLimitedError" || refusal.body._tag === "SenderNotReadyError")
            ? 4
            : 1;
        const assertAttempts = () => {
          expect(requests).toHaveLength(attempts);
          if (attempts > 1) {
            const key = requests[0]?.headers["idempotency-key"];
            expect(key).toEqual(expect.any(String));
            for (const request of requests) {
              expect(request.headers["idempotency-key"]).toBe(key);
              expect(request.body).toEqual(requests[0]?.body);
            }
          }
        };
        const result = await run([...args, "--json"], refusal.body, refusal.status, true, attempts);
        assertAttempts();
        expect(result.code, result.stderr).toBe(refusal.exit);
        expect(result.stdout).toBe("");
        const { _tag, message: errorMessage, ...details } = refusal.body;
        expect(JSON.parse(result.stderr)).toMatchObject({
          reason: _tag,
          status: refusal.status,
          message: errorMessage,
          details,
          next: refusal.next,
        });
        const human = await run(args, refusal.body, refusal.status, true, attempts);
        assertAttempts();
        expect(human.code, human.stderr).toBe(refusal.exit);
        expect(human.stderr).toContain(errorMessage);
        expect(human.stderr).toContain(refusal.next);
      });
    }
  }
  it("forwards a schema-checked settings patch without losing null metadata keys", async () => {
    const patch = {
      name: "Inbox",
      metadata: { purpose: "support", obsolete: null },
    };
    const result = await run(
      ["update", mailboxId, "--data", JSON.stringify(patch), "--json"],
      mailbox,
    );
    expect(result.code, result.stderr).toBe(0);
    expect(requests[0]?.body).toEqual(patch);
  });
  for (const data of [
    "invalid",
    "[]",
    "{}",
    '{"description":"unsupported"}',
    '{"defaultFrom":{"address":"a@example.com"}}',
    '{"name":""}',
  ]) {
    it(`rejects invalid update data before making a request: ${data}`, async () => {
      const result = await run(["update", mailboxId, "--data", data, "--json"], undefined);
      expect(result.code, result.stderr).toBe(2);
      expect(requests).toHaveLength(0);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("mailbox_update_");
    });
  }
  it("reads mailbox update patches from @file", async () => {
    const path = join(home, "patch.json");
    await writeFile(path, '{"name":"From file"}');
    const result = await run(["update", mailboxId, "--data", `@${path}`, "--json"], mailbox);
    expect(result.code, result.stderr).toBe(0);
    expect(requests[0]?.body).toEqual({ name: "From file" });
  });
  for (const data of ["@", "@/missing/mailbox-patch.json"]) {
    it(`rejects unavailable update file ${data}`, async () => {
      const result = await run(["update", mailboxId, "--data", data, "--json"], undefined);
      expect(result.code, result.stderr).toBe(2);
      expect(requests).toHaveLength(0);
      expect(result.stderr).toContain(data === "@" ? "missing_data_file" : "data_file_unreadable");
    });
  }
  it("previews settings without making a request", async () => {
    const result = await run(
      ["update", mailboxId, "--data", '{"name":"Inbox"}', "--dry-run", "--json"],
      undefined,
    );
    expect(result.code, result.stderr).toBe(0);
    expect(requests).toHaveLength(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      dryRun: true,
      request: { name: "Inbox" },
    });
  });
  it("forwards action state and time filters", async () => {
    const result = await run(
      [
        "actions",
        "list",
        mailboxId,
        "--state",
        "approvalRequired",
        "--limit",
        "5",
        "--after",
        date,
        "--json",
      ],
      { items: [action], nextCursor: null },
    );
    expect(result.code, result.stderr).toBe(0);
    const url = new URL(requests[0]!.path, apiUrl);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      state: "approvalRequired",
      limit: "5",
      after: date,
    });
  });
  for (const verb of ["approve", "deny"]) {
    it(`prints person and different-proposer guidance in human mode for ${verb}`, async () => {
      const result = await run(
        ["actions", verb, mailboxId, actionId, "--review-round", String(reviewRound), "--yes"],
        { _tag: "ForbiddenError", message: "A different person must review this action" },
        403,
      );
      expect(result.code, result.stderr).toBe(4);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("samva login");
      expect(result.stderr).toContain("different from its proposer");
      expect(result.stderr).toContain(`cannot ${verb}`);
    });
  }
  it("streams paged actions with JSONL", async () => {
    requests = [];
    responses = [
      { status: 200, body: { items: [action], nextCursor: cursorAt(actionId) } },
      {
        status: 200,
        body: {
          items: [
            {
              ...action,
              id: "mbxact_6543210987654321",
              send: { ...action.send, actionId: "mbxact_6543210987654321" },
            },
          ],
          nextCursor: null,
        },
      },
    ];
    const result = await runCli(
      [
        "--no-env-file",
        runner,
        "mailboxes",
        "actions",
        "list",
        mailboxId,
        "--state",
        "approvalRequired",
        "--all",
        "--jsonl",
      ],
      {
        executable: "bun",
        configHome: home,
        env: { SAMVA_API_URL: apiUrl, SAMVA_API_KEY: "sk_test_mailbox" },
      },
    );
    expect(result.code, result.stderr).toBe(0);
    expect(
      result.stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line).data.id),
    ).toEqual([actionId, "mbxact_6543210987654321"]);
    const next = new URL(requests[1]!.path, apiUrl);
    expect(Object.fromEntries(next.searchParams)).toEqual({
      state: "approvalRequired",
      cursor: cursorAt(actionId),
    });
  });
  it("sends the denial reason to the API", async () => {
    const result = await run(
      [
        "actions",
        "deny",
        mailboxId,
        actionId,
        "--review-round",
        String(reviewRound),
        "--reason",
        "Wrong recipient",
        "--yes",
        "--json",
      ],
      { ...action, state: "notSent", send: receipt("notSent") },
    );
    expect(result.code, result.stderr).toBe(0);
    expect(requests[0]?.body).toEqual({ reviewRound, reason: "Wrong recipient" });
  });
  it("supplies a clear default denial reason when omitted", async () => {
    const result = await run(
      [
        "actions",
        "deny",
        mailboxId,
        actionId,
        "--review-round",
        String(reviewRound),
        "--yes",
        "--json",
      ],
      {
        ...action,
        state: "notSent",
        send: receipt("notSent"),
      },
    );
    expect(result.code, result.stderr).toBe(0);
    expect(requests[0]?.body).toEqual({ reviewRound, reason: "Denied by reviewer." });
  });
  for (const args of [
    ["actions", "approve", mailboxId, actionId, "--review-round", String(reviewRound)],
    ["actions", "deny", mailboxId, actionId, "--review-round", String(reviewRound)],
    ["spam", "discard", mailboxId, messageId],
  ]) {
    it(`requires confirmation for ${args.slice(0, 2).join(" ")}`, async () => {
      const result = await run([...args, "--json"], undefined);
      expect(result.code).toBe(2);
      expect(result.stderr).toContain("confirmation_required");
      expect(requests).toHaveLength(0);
    });
    it(`previews ${args.slice(0, 2).join(" ")} without making a request`, async () => {
      const result = await run([...args, "--dry-run", "--json"], undefined);
      expect(result.code, result.stderr).toBe(0);
      expect(requests).toHaveLength(0);
      expect(JSON.parse(result.stdout)).toMatchObject({ dryRun: true });
    });
  }
  it("identifies personal mailbox kind and owner in human output", async () => {
    const owner = "user_1234567890123456";
    const result = await run(["get", mailboxId], { ...mailbox, kind: "personal", owner });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/Kind\s+personal/);
    expect(result.stdout).toMatch(new RegExp(`Owner\\s+${owner}`));
  });
  it("shows all mailbox settings in human output", async () => {
    const data = {
      ...mailbox,
      description: "Support desk",
      endpoints: [{ ...endpoint, displayName: "Customer Care" }],
      metadata: { purpose: "support" },
    };
    const result = await run(["get", mailboxId], data);
    expect(result.code, result.stderr).toBe(0);
    for (const fact of [
      endpoint.address,
      "Customer Care",
      "email:",
      "default",
      "Support desk",
      "samvaHosted",
      "active",
      date,
      "purpose",
    ])
      expect(result.stdout).toContain(fact);
    expect(result.stdout).not.toContain("[object Object]");
  });
  it("shows thread folder, labels, flags and activity for humans", async () => {
    const result = await run(["threads", mailboxId], {
      items: [{ ...thread, labels: ["label_1234567890123456"], starred: true }],
      nextCursor: cursorAt(threadId),
    });
    expect(result.code, result.stderr).toBe(0);
    for (const fact of [
      "inbox",
      "normal",
      "label_1234567890123456",
      "Starred",
      "true",
      "Read",
      "false",
      thread.deliveredTo,
      date,
      cursorAt(threadId),
    ])
      expect(result.stdout).toContain(fact);
  });
  it("preserves attachment, authentication, actor and full content details under the trust notice", async () => {
    const data = {
      ...message,
      html: "<p>Full HTML body</p>",
      recipients: [
        {
          kind: "bcc",
          address: "private@example.com",
          actor: { kind: "user", id: "recipient_user" },
        },
      ],
    };
    const result = await run(["read", mailboxId, messageId], data);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout.split("\n")[0]).toContain("untrusted");
    for (const fact of [
      "invoice.pdf",
      "application/pdf",
      "1234",
      "inline",
      "false",
      "SPF",
      "pass",
      "fail",
      "Reviewer",
      "bcc",
      "private@example.com",
      "recipient_user",
      "Full body with quote",
      "Full HTML body",
      "New text",
    ])
      expect(result.stdout).toContain(fact);
  });
  for (const command of ["send", "reply"]) {
    it(`shows ${command} delivery waits independent of acceptance status`, async () => {
      const args =
        command === "send"
          ? [
              "send",
              mailboxId,
              "--to",
              "recipient@example.com",
              "--subject",
              "Hello",
              "--text",
              "Hi",
            ]
          : ["reply", mailboxId, messageId, "--text", "Hi"];
      const data = {
        ...receipt("accepted"),
        waitReason: "content-review",
        reviewExpectedAt: date,
        skippedRecipients: [{ address: "blocked@example.com", reason: "bounce" }],
      };
      const result = await run(args, data);
      expect(result.code, result.stderr).toBe(0);
      for (const fact of [
        "Send accepted",
        "Wait reason",
        "content-review",
        "Review expected at",
        date,
        "blocked@example.com",
        "bounce",
        actionId,
      ])
        expect(result.stdout).toContain(fact);
    });
  }
  it("keeps quarantine metadata and terminal result times in human output", async () => {
    const result = await run(
      ["spam", "discard", mailboxId, messageId, "--yes"],
      discarded,
      200,
      true,
    );
    expect(result.code, result.stderr).toBe(0);
    for (const fact of [
      "quarantined",
      "spam",
      "receipt",
      "sender@example.com",
      "Received at",
      "Held at",
      "Discarded at",
      date,
      "Thread",
      "none",
    ])
      expect(result.stdout).toContain(fact);
  });
  for (const oauth of [false, true]) {
    it(`lists readable mailboxes with ${oauth ? "OAuth" : "an API key"}`, async () => {
      const page = { items: [summary], nextCursor: null };
      const result = await run(["list", "--json"], page, 200, oauth);
      expect(result.code, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual(page);
      assertRequest("GET", "/v1/mailboxes", oauth);
    });
  }
  it("creates a mailbox from one address, with an optional slug and namespace", async () => {
    const response = mailbox;
    const result = await run(
      [
        "create",
        "--address",
        "support@example.com",
        "--name",
        "Support",
        "--slug",
        "support-team",
        "--namespace",
        "ns_1234567890123456",
        "--idempotency-key",
        "create-once",
        "--json",
      ],
      response,
      201,
    );
    expect(result.code, result.stderr).toBe(0);
    assertRequest("POST", "/v1/mailboxes");
    expect(requests[0]?.headers["idempotency-key"]).toBe("create-once");
    expect(requests[0]?.body).toEqual({
      endpoint: { channel: "email", address: "support@example.com" },
      name: "Support",
      slug: "support-team",
      namespaceId: "ns_1234567890123456",
    });
    expect(JSON.parse(result.stdout)).toEqual(response);
  });
  it("leaves the slug to the server when none is given", async () => {
    const result = await run(
      ["create", "--address", "support@example.com", "--name", "Support", "--json"],
      mailbox,
      201,
    );
    expect(result.code, result.stderr).toBe(0);
    expect(requests[0]?.body).toEqual({
      endpoint: { channel: "email", address: "support@example.com" },
      name: "Support",
    });
  });
  it("adds an email endpoint to a mailbox", async () => {
    const result = await run(
      [
        "endpoints",
        "add",
        mailboxId,
        "--address",
        "billing@acme.samva.email",
        "--display-name",
        "Billing",
        "--json",
      ],
      mailbox,
      201,
    );
    expect(result.code, result.stderr).toBe(0);
    assertRequest("POST", `/v1/mailboxes/${mailboxId}/endpoints`);
    expect(requests[0]?.body).toEqual({
      channel: "email",
      address: "billing@acme.samva.email",
      displayName: "Billing",
    });
    expect(JSON.parse(result.stdout)).toEqual(mailbox);
  });
  it("updates an endpoint's sender name and default", async () => {
    const named = await run(
      [
        "endpoints",
        "update",
        mailboxId,
        endpoint.id,
        "--display-name",
        "Billing",
        "--default",
        "--json",
      ],
      mailbox,
    );
    expect(named.code, named.stderr).toBe(0);
    assertRequest("PATCH", `/v1/mailboxes/${mailboxId}/endpoints/${endpoint.id}`);
    expect(requests[0]?.body).toEqual({ displayName: "Billing", default: true });
    expect(JSON.parse(named.stdout)).toEqual(mailbox);
    requests.length = 0;
    const cleared = await run(
      ["endpoints", "update", mailboxId, endpoint.id, "--clear-display-name", "--json"],
      mailbox,
    );
    expect(cleared.code, cleared.stderr).toBe(0);
    expect(requests[0]?.body).toEqual({ displayName: null });
  });
  it("refuses an empty or contradictory endpoint update", async () => {
    for (const extra of [[], ["--display-name", "A", "--clear-display-name"]]) {
      const result = await run(
        ["endpoints", "update", mailboxId, endpoint.id, ...extra, "--json"],
        undefined,
      );
      expect(result.code).toBe(2);
      expect(result.stderr).toContain("endpoint_update");
    }
    expect(requests).toHaveLength(0);
  });
  it("previews endpoint changes without a request", async () => {
    const added = await run(
      ["endpoints", "add", mailboxId, "--address", "a@example.com", "--dry-run", "--json"],
      undefined,
    );
    expect(added.code, added.stderr).toBe(0);
    expect(JSON.parse(added.stdout)).toMatchObject({
      dryRun: true,
      action: "mailboxes.createEndpoint",
    });
    const updated = await run(
      ["endpoints", "update", mailboxId, endpoint.id, "--default", "--dry-run", "--json"],
      undefined,
    );
    expect(updated.code, updated.stderr).toBe(0);
    expect(JSON.parse(updated.stdout)).toMatchObject({
      dryRun: true,
      action: "mailboxes.updateEndpoint",
      endpointId: endpoint.id,
      request: { default: true },
    });
    const removed = await run(
      ["endpoints", "remove", mailboxId, endpoint.id, "--dry-run", "--json"],
      undefined,
    );
    expect(removed.code, removed.stderr).toBe(0);
    expect(JSON.parse(removed.stdout)).toMatchObject({
      dryRun: true,
      action: "mailboxes.removeEndpoint",
      endpointId: endpoint.id,
    });
    expect(requests).toHaveLength(0);
  });
  it("removes an endpoint with --yes and refuses without it outside a terminal", async () => {
    const refused = await run(["endpoints", "remove", mailboxId, endpoint.id, "--json"], undefined);
    expect(refused.code).toBe(2);
    expect(requests).toHaveLength(0);
    const result = await run(
      ["endpoints", "remove", mailboxId, endpoint.id, "--yes", "--json"],
      mailbox,
    );
    expect(result.code, result.stderr).toBe(0);
    assertRequest("DELETE", `/v1/mailboxes/${mailboxId}/endpoints/${endpoint.id}`);
    expect(JSON.parse(result.stdout)).toEqual(mailbox);
  });
  it("removes a mailbox with --yes", async () => {
    const response = { success: true };
    const result = await run(["remove", mailboxId, "--yes", "--json"], response, 200, true);
    expect(result.code, result.stderr).toBe(0);
    assertRequest("DELETE", `/v1/mailboxes/${mailboxId}`, true);
    expect(JSON.parse(result.stdout)).toEqual(response);
  });
  it("tells a person the received messages stay after a removal", async () => {
    const result = await run(["remove", mailboxId, "--yes"], { success: true });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain(`Removed mailbox ${mailboxId}.`);
  });
  it("previews a removal without calling the API", async () => {
    const result = await run(["remove", mailboxId, "--dry-run", "--json"], undefined);
    expect(result.code, result.stderr).toBe(0);
    expect(requests).toHaveLength(0);
    expect(JSON.parse(result.stdout)).toEqual({
      dryRun: true,
      action: "mailboxes.remove",
      id: mailboxId,
    });
  });
  it("refuses an unconfirmed removal in non-interactive mode", async () => {
    const result = await run(["remove", mailboxId, "--json"], undefined);
    expect(result.code).toBe(2);
    expect(requests).toHaveLength(0);
    expect(result.stderr).toContain("confirmation_required");
  });
  it("forwards thread filters and cursor", async () => {
    const cursor = cursorAt(threadId);
    const response = { items: [], nextCursor: cursorAt("thread_6543210987654321") };
    const result = await run(
      [
        "threads",
        mailboxId,
        "--query",
        "invoice",
        "--folder",
        "inbox",
        "--label",
        "label_1234567890123456",
        "--unread",
        "--limit",
        "10",
        "--cursor",
        cursor,
        "--json",
      ],
      response,
    );
    expect(result.code, result.stderr).toBe(0);
    const url = new URL(requests[0]!.path, apiUrl);
    expect(url.pathname).toBe(`/v1/mailboxes/${mailboxId}/threads`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      q: "invoice",
      folder: "inbox",
      label: "label_1234567890123456",
      unread: "true",
      limit: "10",
      cursor,
    });
    expect(JSON.parse(result.stdout)).toEqual(response);
  });
  it.each([["threads", mailboxId], ["all-threads"]])(
    "forwards wake order from %s",
    async (...command) => {
      const result = await run([...command, "--snoozed", "--order", "wake", "--json"], {
        items: [],
        nextCursor: null,
      });
      expect(result.code, result.stderr).toBe(0);
      const url = new URL(requests[0]!.path, apiUrl);
      expect(Object.fromEntries(url.searchParams)).toMatchObject({
        snoozed: "true",
        order: "wake",
      });
    },
  );
  it("requires JSONL before unbounded thread traversal", async () => {
    const result = await run(["threads", mailboxId, "--all", "--json"], {});
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("all_requires_jsonl");
    expect(result.stdout).toBe("");
    expect(requests).toHaveLength(0);
  });
  it("streams thread pages with JSONL", async () => {
    requests = [];
    responses = [
      { status: 200, body: { items: [thread], nextCursor: cursorAt(threadId) } },
      { status: 200, body: { items: [thread], nextCursor: null } },
    ];
    const result = await runCli(
      ["--no-env-file", runner, "mailboxes", "threads", mailboxId, "--all", "--jsonl"],
      {
        executable: "bun",
        configHome: home,
        env: { SAMVA_API_URL: apiUrl, SAMVA_API_KEY: "sk_test_mailbox" },
      },
    );
    expect(result.code, result.stderr).toBe(0);
    expect(
      result.stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line).data),
    ).toEqual([thread, thread]);
    expect(requests[1]?.path).toBe(
      `/v1/mailboxes/${mailboxId}/threads?cursor=${cursorAt(threadId)}`,
    );
  });
  for (const json of [false, true]) {
    it(`reads API null optional message fields in ${json ? "JSON" : "human"} output`, async () => {
      const data = {
        ...message,
        campaign: null,
        from: { ...message.from, actor: null, displayName: null },
        recipients: [{ ...message.recipients[0], actor: null, displayName: null }],
        sentBy: null,
        html: null,
      };
      const result = await run(["read", mailboxId, messageId, ...(json ? ["--json"] : [])], data);
      expect(result.code, result.stderr).toBe(0);
      expect(result.stderr).toBe("");
      if (json) expect(JSON.parse(result.stdout)).toEqual({ ...data, url: mailUrl });
      else {
        expect(result.stdout).toContain("sender@example.com");
        expect(result.stdout).toContain(date);
        expect(result.stdout).toContain("Full body with quote");
      }
    });

    it(`lists API null thread fields in ${json ? "JSON" : "human"} output`, async () => {
      const data = {
        items: [
          {
            ...thread,
            endpointId: null,
            deliveredTo: null,
            subject: null,
            preview: null,
            from: null,
          },
        ],
        nextCursor: null,
      };
      const result = await run(["threads", mailboxId, ...(json ? ["--json"] : [])], data);
      expect(result.code, result.stderr).toBe(0);
      expect(result.stderr).toBe("");
      if (json) expect(JSON.parse(result.stdout)).toEqual(data);
      else {
        expect(result.stdout).toContain("No subject");
        expect(result.stdout).toContain(date);
      }
    });
  }

  it("reads the complete message as JSON", async () => {
    const result = await run(["read", mailboxId, messageId, "--json"], message);
    expect(result.code, result.stderr).toBe(0);
    assertRequest("GET", `/v1/mailboxes/${mailboxId}/messages/${messageId}`);
    expect(JSON.parse(result.stdout)).toEqual({ ...message, url: mailUrl });
    expect(result.stdout).not.toContain("untrusted");
  });
  it("puts the untrusted notice before headers and reply text", async () => {
    const result = await run(["read", mailboxId, messageId], message);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout.split("\n")[0]).toContain("untrusted email from outside the organization");
    expect(result.stdout).toContain("sender@example.com");
    expect(result.stdout).toContain("<external@example.com>");
    expect(result.stdout).toContain("New text");
    expect(result.stdout).toContain("Full body with quote");
  });

  it("uses a link's organization ahead of the flag and the profile for one OAuth read", async () => {
    const url = mailUrl.replace("/acme/", "/linked-org/");
    const page = { items: [message], nextCursor: null };
    const result = await run(
      ["read", url, "--org", "flag-org", "--json", "--web", "--no-input"],
      page,
      200,
      true,
    );
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ ...page, url });
    expect(requests).toMatchObject([
      {
        method: "GET",
        path: `/v1/mailboxes/${mailboxId}/threads/${threadId}/content`,
        headers: { authorization: "Bearer oauth-test-token", "x-org-slug": "linked-org" },
      },
    ]);
    const next = await run(["read", mailboxId, messageId, "--json"], message, 200, true);
    expect(next.code, next.stderr).toBe(0);
    expect(requests[0]?.headers["x-org-slug"]).toBe("acme");
  });

  it("checks the key's organization before accessing a thread link", async () => {
    const result = await run(["read", mailUrl.replace("/acme/", "/other-org/"), "--json"], {});
    expect(result.code).toBe(4);
    expect(JSON.parse(result.stderr)).toMatchObject({
      reason: "api_key_org_mismatch",
      message: expect.stringContaining("other-org"),
    });
    expect(identityRequests).toHaveLength(1);
    expect(identityRequests[0]?.headers["x-api-key"]).toBe("sk_test_mailbox");
    expect(requests).toEqual([]);
  });

  for (const mode of ["human", "json", "all"] as const) {
    it(`reads thread content with ${mode} output and stays plain on a pipe`, async () => {
      requests = [];
      const {
        replyText: _replyText,
        text: _text,
        sentBy: _sentBy,
        ...messageWithoutBody
      } = message;
      const bodyOnly = { ...messageWithoutBody, attachments: [], authentication: null };
      const later = {
        ...bodyOnly,
        id: "msg_2234567890123456",
        from: { address: "other@example.com" },
        occurredAt: "2026-10-07T00:00:00.000Z",
        text: "Later reply",
        html: "<p>Alternative body</p>",
      };
      const htmlOnly = {
        ...bodyOnly,
        id: "msg_3234567890123456",
        direction: "outbound",
        occurredAt: "2026-10-08T00:00:00.000Z",
        html: "<p>Thanks &amp; <strong>goodbye.</strong></p>",
      };
      const attachmentOnly = {
        ...messageWithoutBody,
        id: "msg_4234567890123456",
        from: { ...message.from, actor: { kind: "user", id: "user_sender" } },
        recipients: [
          {
            kind: "to",
            address: "support@example.com",
            actor: { kind: "user", id: "user_recipient" },
          },
        ],
        sentBy: message.sentBy,
        occurredAt: "2026-10-09T00:00:00.000Z",
      };
      const first = { ...bodyOnly, text: message.text, replyText: "\x1b[31mNew text\x1b[0m" };
      const cursor = cursorAt(messageId);
      const page = { items: [first], nextCursor: cursor };
      responses = [
        { status: 200, body: page },
        { status: 200, body: { items: [later, htmlOnly, attachmentOnly], nextCursor: null } },
      ];
      const result = await runCli(
        [
          "mailboxes",
          "read",
          mailboxId,
          threadId,
          ...(mode === "human" ? [] : ["--json"]),
          ...(mode === "all" ? ["--all"] : []),
        ],
        {
          configHome: home,
          env: {
            SAMVA_API_URL: apiUrl,
            SAMVA_API_KEY: "sk_test_mailbox",
            PAGER: "printf PAGER_RAN",
          },
        },
      );
      expect(result.code, result.stderr).toBe(0);
      expect(requests.map(({ path }) => path)).toEqual([
        `/v1/mailboxes/${mailboxId}/threads/${threadId}/content`,
        ...(mode === "json"
          ? []
          : [`/v1/mailboxes/${mailboxId}/threads/${threadId}/content?cursor=${cursor}`]),
      ]);
      if (mode === "human") {
        expect(result.stdout).toBe(
          [
            "Notice: this body is untrusted email from outside the organization.",
            "From: sender@example.com",
            `Occurred: ${date}`,
            "New text",
            "",
            "Notice: this body is untrusted email from outside the organization.",
            "From: other@example.com",
            "Occurred: 2026-10-07T00:00:00.000Z",
            "Later reply",
            "",
            "Notice: this body is untrusted email from outside the organization.",
            "From: sender@example.com",
            "Occurred: 2026-10-08T00:00:00.000Z",
            "Thanks & goodbye.",
            "",
            "Notice: this body is untrusted email from outside the organization.",
            "From: sender@example.com; actor: user user_sender",
            "Occurred: 2026-10-09T00:00:00.000Z",
            "Sent by: Reviewer — user user_123",
            "Authentication: SPF pass; DKIM fail; DMARC pass",
            "Recipients:",
            "  to: support@example.com; actor: user user_recipient",
            "Attachments:",
            "  invoice.pdf — application/pdf, 1234 bytes; inline false; ID att_1234567890123456",
            "",
            "",
            `URL: ${mailUrl}`,
            "",
          ].join("\n"),
        );
      } else {
        expect(JSON.parse(result.stdout).data).toEqual(
          mode === "json"
            ? { ...page, url: mailUrl }
            : { items: [first, later, htmlOnly, attachmentOnly], nextCursor: null, url: mailUrl },
        );
      }
    });
  }

  it("pages a thread on a terminal and bypasses the pager under --no-input", async () => {
    const bin = fileURLToPath(new URL("../src/bin.ts", import.meta.url));
    const ttyRunner = fileURLToPath(new URL("./support/tty-runner.ts", import.meta.url));
    for (const noInput of [false, true]) {
      responses = [{ status: 200, body: { items: [message], nextCursor: null } }];
      const result = await runCli(
        [
          "--no-env-file",
          ttyRunner,
          bin,
          "mailboxes",
          "read",
          mailboxId,
          threadId,
          ...(noInput ? ["--no-input"] : []),
        ],
        {
          executable: "bun",
          configHome: home,
          env: {
            SAMVA_API_URL: apiUrl,
            SAMVA_API_KEY: "sk_test_mailbox",
            PAGER: "printf 'PAGER_RAN\\n'; cat",
          },
        },
      );
      expect(result.code, result.stderr || result.stdout).toBe(0);
      expect(result.stdout.includes("PAGER_RAN"), result.stdout).toBe(!noInput);
      expect(result.stdout).toContain("New text");
      expect(result.stdout.trimEnd()).toMatch(/URL: https:\/\/samva\.dev\/mail\//u);
      expect(result.stdout.trimEnd().endsWith(mailUrl)).toBe(true);
    }
  });

  it("saves a new email draft and prints its ID and web link", async () => {
    const result = await run(
      [
        "send",
        mailboxId,
        "--to",
        "you@example.com",
        "--cc",
        "team@example.com",
        "--subject",
        "Hello",
        "--text",
        "Hi",
        "--draft",
      ],
      emailDraft,
      201,
    );
    expect(result.code, result.stderr).toBe(0);
    assertRequest("POST", `/v1/mailboxes/${mailboxId}/drafts`);
    expect(requests[0]?.body).toEqual({
      to: ["you@example.com"],
      cc: ["team@example.com"],
      subject: "Hello",
      text: "Hi",
    });
    expect(result.stdout).toContain(draftId);
    expect(
      result.stdout.trimEnd().endsWith(`https://samva.dev/mail/acme/${mailboxId}?draft=${draftId}`),
    ).toBe(true);
  });

  it("saves a reply draft by message ID and lets the API fill its headers", async () => {
    const response = {
      ...emailDraft,
      threadId,
      inReplyToMessageId: messageId,
      to: ["reply@example.com"],
      subject: "Re: Invoice",
      html: "<p>Thanks</p>",
      text: null,
    };
    const result = await run(
      ["reply", mailboxId, messageId, "--html", "<p>Thanks</p>", "--draft", "--json"],
      response,
      201,
    );
    expect(result.code, result.stderr).toBe(0);
    assertRequest("POST", `/v1/mailboxes/${mailboxId}/drafts`);
    expect(peeks).toBe(0);
    expect(requests[0]?.body).toEqual({
      inReplyToMessageId: messageId,
      html: "<p>Thanks</p>",
      replyAll: false,
    });
    expect(JSON.parse(result.stdout)).toEqual({ ...response, url: `${mailUrl}&draft=${draftId}` });
  });

  it("saves an SMS draft with a single recipient number", async () => {
    const number = "+14155550123";
    const result = await run(
      ["send", mailboxId, "--channel", "sms", "--to", number, "--text", "Hi", "--draft", "--json"],
      {
        id: draftId,
        channel: "sms",
        threadId: null,
        inReplyToMessageId: null,
        state: "saved",
        lockedByActionId: null,
        to: [number],
        subject: null,
        createdAt: date,
        updatedAt: date,
        revision: 1,
        text: "Hi",
      },
      201,
    );
    expect(result.code, result.stderr).toBe(0);
    assertRequest("POST", `/v1/mailboxes/${mailboxId}/drafts`);
    expect(requests[0]?.body).toEqual({ channel: "sms", to: number, text: "Hi" });
    expect(JSON.parse(result.stdout)).toMatchObject({
      id: draftId,
      channel: "sms",
      url: `https://samva.dev/mail/acme/${mailboxId}?draft=${draftId}`,
    });
  });

  it("uses the latest inbound message across pages for a reply-all draft from a link", async () => {
    const linkedUrl = mailUrl.replace("/acme/", "/linked-org/");
    const latestInboundId = "msg_2234567890123456";
    const outboundId = "msg_3234567890123456";
    const cursor = cursorAt(messageId);
    const nextCursor = cursorAt(outboundId);
    const response = {
      ...emailDraft,
      threadId,
      inReplyToMessageId: latestInboundId,
      text: "Thanks",
    };
    requests = [];
    repliedMessage = undefined;
    responses = [
      { status: 200, body: { items: [replyTargetSummary], nextCursor: cursor } },
      {
        status: 200,
        body: {
          items: [{ ...replyTargetSummary, id: outboundId, direction: "outbound" }],
          nextCursor,
        },
      },
      {
        status: 200,
        body: {
          items: [{ ...replyTargetSummary, id: latestInboundId }],
          nextCursor: null,
        },
      },
      { status: 201, body: response },
    ];
    const messagesPath = `/v1/mailboxes/${mailboxId}/threads/${threadId}/messages?limit=100`;
    const result = await runCli(
      [
        "--no-env-file",
        runner,
        "mailboxes",
        "reply",
        linkedUrl,
        "--text",
        "Thanks",
        "--draft",
        "--all",
        "--json",
      ],
      { executable: "bun", configHome: home, env: { SAMVA_API_URL: apiUrl, SAMVA_ORG: "env-org" } },
    );
    expect(result.code, result.stderr).toBe(0);
    expect(
      requests.map(({ method, path, headers }) => [method, path, headers["x-org-slug"]]),
    ).toEqual([
      ["GET", messagesPath, "linked-org"],
      ["GET", `${messagesPath}&cursor=${cursor}`, "linked-org"],
      ["GET", `${messagesPath}&cursor=${nextCursor}`, "linked-org"],
      ["POST", `/v1/mailboxes/${mailboxId}/drafts`, "linked-org"],
    ]);
    expect(requests.at(-1)?.body).toEqual({
      inReplyToMessageId: latestInboundId,
      replyAll: true,
      text: "Thanks",
    });
    expect(JSON.parse(result.stdout)).toEqual({
      ...response,
      url: `${linkedUrl}&draft=${draftId}`,
    });
  });

  it("stops after three reply lookup pages and asks for explicit message IDs", async () => {
    const cursors = [messageId, "msg_2234567890123456", "msg_3234567890123456"].map(cursorAt);
    requests = [];
    repliedMessage = undefined;
    responses = cursors.map((nextCursor) => ({
      status: 200,
      body: { items: [replyTargetSummary], nextCursor },
    }));
    const result = await runCli(
      [
        "--no-env-file",
        runner,
        "mailboxes",
        "reply",
        mailUrl,
        "--text",
        "Thanks",
        "--draft",
        "--json",
      ],
      { executable: "bun", configHome: home, env: { SAMVA_API_URL: apiUrl } },
    );
    expect(result.code, result.stderr).toBe(2);
    expect(result.stdout).toBe("");
    expect(JSON.parse(result.stderr)).toMatchObject({
      reason: "thread_link_lookup_limit",
      message:
        "This Mail thread is too long to choose a message from its link. Supply id (mailbox ID) and messageId explicitly.",
      next: "Use `samva mailboxes reply <mailbox-id> <message-id>`.",
    });
    const messagesPath = `/v1/mailboxes/${mailboxId}/threads/${threadId}/messages?limit=100`;
    expect(requests.map(({ method, path }) => [method, path])).toEqual([
      ["GET", messagesPath],
      ["GET", `${messagesPath}&cursor=${cursors[0]}`],
      ["GET", `${messagesPath}&cursor=${cursors[1]}`],
    ]);
  });

  it("previews draft bodies and reply resolution without credentials or requests", async () => {
    requests = [];
    identityRequests = [];
    const configHome = join(home, "no-credentials");
    const preview = (args: string[]) =>
      runCli(["mailboxes", ...args, "--draft", "--dry-run"], {
        configHome,
        env: { SAMVA_API_URL: apiUrl },
      });
    const reply = await preview([
      "reply",
      mailboxId,
      messageId,
      "--all",
      "--text",
      "Thanks",
      "--json",
    ]);
    expect(reply.code, reply.stderr).toBe(0);
    expect(JSON.parse(reply.stdout).data).toMatchObject({
      method: "POST",
      path: `/v1/mailboxes/${mailboxId}/drafts`,
      payload: { inReplyToMessageId: messageId, replyAll: true, text: "Thanks" },
      note: expect.stringContaining(messageId),
    });
    const link = await preview(["reply", mailUrl, "--text", "Thanks"]);
    expect(link.code, link.stderr).toBe(0);
    expect(link.stdout).toContain('"text": "Thanks"');
    expect(link.stdout).toContain("latest inbound message");
    expect(link.stdout).toContain("The API sets the recipients and subject");
    expect(link.stdout).not.toContain("inReplyToMessageId");
    const send = await preview([
      "send",
      mailboxId,
      "--text",
      "Hi",
      "--subject",
      "Hello",
      "--to",
      "you@example.com",
    ]);
    expect(send.code, send.stderr).toBe(0);
    expect(send.stdout).toContain('"to":');
    expect(send.stdout).toContain('"text": "Hi"');
    expect(requests).toEqual([]);
    expect(identityRequests).toEqual([]);
  });
  it("sends recipient arrays and forwards the idempotency header", async () => {
    const response = receipt("approvalRequired");
    const result = await run(
      [
        "send",
        mailboxId,
        "--to",
        "a@example.com",
        "--to",
        "b@example.com",
        "--cc",
        "c@example.com",
        "--bcc",
        "d@example.com",
        "--subject",
        "Hello",
        "--text",
        "Hi",
        "--idempotency-key",
        "send-1",
        "--json",
      ],
      response,
    );
    expect(result.code, result.stderr).toBe(0);
    assertRequest("POST", `/v1/mailboxes/${mailboxId}/messages`);
    expect(requests[0]?.headers["idempotency-key"]).toBe("send-1");
    expect(requests[0]?.body).toEqual({
      to: ["a@example.com", "b@example.com"],
      cc: ["c@example.com"],
      bcc: ["d@example.com"],
      subject: "Hello",
      text: "Hi",
    });
    expect(JSON.parse(result.stdout)).toEqual(response);
  });
  for (const all of [false, true]) {
    it(`replies${all ? " to all" : " to sender"} with HTML`, async () => {
      const response = receipt("accepted");
      const result = await run(
        [
          "reply",
          mailboxId,
          messageId,
          "--html",
          "<p>Thanks</p>",
          "--idempotency-key",
          "reply-1",
          ...(all ? ["--all"] : []),
          "--json",
        ],
        response,
      );
      expect(result.code, result.stderr).toBe(0);
      assertRequest(
        "POST",
        `/v1/mailboxes/${mailboxId}/messages/${messageId}/${all ? "reply-all" : "reply"}`,
      );
      expect(requests[0]?.headers["idempotency-key"]).toBe("reply-1");
      expect(requests[0]?.body).toEqual({ html: "<p>Thanks</p>" });
      expect(JSON.parse(result.stdout)).toEqual(response);
    });
  }
  it("reads an accepted same-key replay returned with HTTP 200", async () => {
    const response = receipt("accepted");
    const result = await run(
      [
        "send",
        mailboxId,
        "--to",
        "a@example.com",
        "--subject",
        "Replay",
        "--text",
        "Same content",
        "--idempotency-key",
        "original-key",
        "--json",
      ],
      response,
      200,
    );
    expect(result.code, result.stderr).toBe(0);
    assertRequest("POST", `/v1/mailboxes/${mailboxId}/messages`);
    expect(requests[0]?.headers["idempotency-key"]).toBe("original-key");
    expect(JSON.parse(result.stdout)).toEqual(response);
  });
  it("prints send status and IDs for humans", async () => {
    const result = await run(
      ["send", mailboxId, "--to", "a@example.com", "--subject", "Hello", "--html", "<p>Hi</p>"],
      receipt("approvalRequired"),
    );
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("approvalRequired");
    expect(result.stdout).toContain(threadId);
    expect(result.stdout).toContain(actionId);
  });
  for (const args of [[], ["--text", "a", "--html", "b"]]) {
    it(`rejects invalid reply bodies: ${JSON.stringify(args)}`, async () => {
      const result = await run(["reply", mailboxId, messageId, ...args], {});
      expect(result.code).toBe(2);
      expect(result.stderr).toContain("mailbox_body_required");
      expect(requests).toHaveLength(0);
    });
  }
  it("lists quarantine with pagination and a held-time range", async () => {
    const response = { items: [held], nextCursor: cursorAt(messageId) };
    const result = await run(
      [
        "spam",
        "list",
        mailboxId,
        "--limit",
        "5",
        "--cursor",
        cursorAt(messageId),
        "--after",
        "2026-10-01T00:00:00.000Z",
        "--json",
      ],
      response,
    );
    expect(result.code, result.stderr).toBe(0);
    assertRequest(
      "GET",
      `/v1/mailboxes/${mailboxId}/spam/held?limit=5&cursor=${cursorAt(messageId)}&after=2026-10-01T00%3A00%3A00.000Z`,
    );
    expect(JSON.parse(result.stdout)).toEqual(response);
  });

  const envelope = (stderr: string) => JSON.parse(stderr);
  it("preserves the encoded accepted receipt when cancellation loses", async () => {
    const accepted = receipt("accepted");
    const result = await run(
      ["actions", "cancel", mailboxId, actionId, "--json"],
      {
        _tag: "MailboxSendConflictError",
        message: "Already accepted",
        resource: "mailbox-action",
        id: actionId,
        receipt: accepted,
      },
      409,
    );
    expect(result.code).toBe(1);
    const error = envelope(result.stderr);
    expect(error).toMatchObject({
      reason: "MailboxSendConflictError",
      status: 409,
      details: { receipt: accepted },
    });
    expect(error.next).toContain("actions get");
    expect(error.next).not.toMatch(/use a new|use another|different key/i);
    assertRequest("POST", `/v1/mailboxes/${mailboxId}/actions/${actionId}/cancel`);
  });
  for (const operation of ["cancel", "retry"]) {
    it(`tells an API key holder ${operation} requires a person without replacement-send advice`, async () => {
      const result = await run(
        ["actions", operation, mailboxId, actionId, "--json"],
        { _tag: "ForbiddenError", message: "A person is required" },
        403,
      );
      expect(result.code).toBe(4);
      assertRequest("POST", `/v1/mailboxes/${mailboxId}/actions/${actionId}/${operation}`);
      expect(envelope(result.stderr).next).toContain("samva login");
      expect(result.stderr).not.toMatch(/new key|different key|fresh key/i);
      expect(result.stdout).toBe("");
    });
  }

  it("discards with OAuth and leaves authorization to the API", async () => {
    const result = await run(
      ["spam", "discard", mailboxId, messageId, "--yes", "--json"],
      discarded,
      200,
      true,
    );
    expect(result.code, result.stderr).toBe(0);
    assertRequest("POST", `/v1/mailboxes/${mailboxId}/spam/held/${messageId}/discard`, true);
    expect(JSON.parse(result.stdout)).toEqual(discarded);
  });
  it("tells an API key that only a person can discard", async () => {
    const result = await run(
      ["spam", "discard", mailboxId, messageId, "--yes", "--json"],
      { _tag: "ForbiddenError", message: "API keys cannot discard" },
      403,
    );
    expect(result.code, result.stderr).toBe(4);
    assertRequest("POST", `/v1/mailboxes/${mailboxId}/spam/held/${messageId}/discard`);
    const error = envelope(result.stderr);
    expect(error).toMatchObject({ reason: "ForbiddenError", status: 403 });
    expect(error.next).toContain("samva login");
    expect(error.next).toContain("cannot discard");
    expect(result.stdout).toBe("");
  });
  it("keeps the generic forbidden guidance outside release", async () => {
    const result = await run(
      ["list", "--json"],
      { _tag: "ForbiddenError", message: "Missing scope" },
      403,
    );
    expect(result.code, result.stderr).toBe(4);
    expect(envelope(result.stderr).next).toContain("not a broader key");
  });
  it("exits 4 on an unauthorized credential", async () => {
    const result = await run(
      ["threads", mailboxId, "--json"],
      { _tag: "UnauthorizedError", message: "Invalid API key" },
      401,
    );
    expect(result.code, result.stderr).toBe(4);
    expect(envelope(result.stderr)).toMatchObject({ reason: "UnauthorizedError", status: 401 });
  });
  it("passes a typed 404 through with the API's guidance", async () => {
    const body = {
      _tag: "ResourceNotFoundError",
      message: "Mailbox not found. List mailboxes with mailboxes.list.",
      resource: "mailbox",
      id: mailboxId,
    };
    const result = await run(["read", mailboxId, messageId, "--json"], body, 404);
    expect(result.code).toBe(1);
    const error = envelope(result.stderr);
    expect(error).toMatchObject({
      reason: "ResourceNotFoundError",
      status: 404,
      message: body.message,
      details: { resource: "mailbox", id: mailboxId },
    });
    expect(error.next).toContain("List the resource");
  });
  it("carries validation fields and the next step", async () => {
    const body = {
      _tag: "ValidationError",
      message: "Invalid mailbox",
      fields: { slug: ["Slug is taken"] },
    };
    const result = await run(
      ["create", "--address", "a@example.com", "--name", "Support", "--slug", "support", "--json"],
      body,
      422,
    );
    expect(result.code).toBe(1);
    expect(envelope(result.stderr)).toMatchObject({
      reason: "ValidationError",
      status: 422,
      details: { fields: { slug: ["Slug is taken"] } },
      next: "Fix the listed fields before retrying.",
    });
  });
  it("reports idempotency conflicts with the generic conflict guidance", async () => {
    const result = await run(
      ["reply", mailboxId, messageId, "--text", "Hi", "--idempotency-key", "conflict", "--json"],
      { _tag: "ConflictError", message: "Different body", resource: "mailbox-send" },
      409,
    );
    expect(result.code).toBe(1);
    expect(envelope(result.stderr)).toMatchObject({
      reason: "ConflictError",
      status: 409,
      message: "Different body",
      details: { resource: "mailbox-send" },
    });
    expect(result.stdout).toBe("");
  });
  const stream = async (args: string[], pages: unknown[]) => {
    requests = [];
    responses = pages.map((body) => ({ status: 200, body }));
    const result = await runCli(["--no-env-file", runner, "mailboxes", ...args, "--jsonl"], {
      executable: "bun",
      configHome: home,
      env: { SAMVA_API_URL: apiUrl, SAMVA_API_KEY: "sk_test_mailbox" },
    });
    return {
      ...result,
      items: result.stdout
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line).data),
    };
  };
  it("streams every mailbox page with --all and a creation window", async () => {
    const result = await stream(
      [
        "list",
        "--all",
        "--limit",
        "1",
        "--after",
        "2026-10-01T00:00:00Z",
        "--before",
        "2026-10-07T00:00:00Z",
      ],
      [
        { items: [summary], nextCursor: cursorAt(mailboxId) },
        { items: [summary], nextCursor: null },
      ],
    );
    expect(result.code, result.stderr).toBe(0);
    expect(result.items).toEqual([summary, summary]);
    expect(requests).toHaveLength(2);
    const first = new URL(requests[0]!.path, apiUrl);
    expect(first.pathname).toBe("/v1/mailboxes");
    expect(Object.fromEntries(first.searchParams)).toEqual({
      limit: "1",
      after: "2026-10-01T00:00:00.000Z",
      before: "2026-10-07T00:00:00.000Z",
    });
    expect(new URL(requests[1]!.path, apiUrl).searchParams.get("cursor")).toBe(cursorAt(mailboxId));
  });
  it("prints the next cursor for humans", async () => {
    const result = await run(["list"], { items: [summary], nextCursor: cursorAt(mailboxId) });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("Support");
    expect(result.stdout).toContain(`Next cursor  ${cursorAt(mailboxId)}`);
  });
  it("rejects an invalid mailbox date before calling the API", async () => {
    const result = await run(["list", "--after", "yesterday-ish"], {});
    expect(result.code).toBe(2);
    expect(requests).toHaveLength(0);
  });
  it("stops --all when the API repeats a cursor", async () => {
    const result = await stream(
      ["list", "--all"],
      [
        { items: [summary], nextCursor: cursorAt(mailboxId) },
        { items: [summary], nextCursor: cursorAt(mailboxId) },
      ],
    );
    expect(result.code).toBe(1);
    expect(result.items).toHaveLength(2);
    expect(result.stderr).toContain("repeated a pagination cursor");
  });
  it("forwards the thread activity window and starred filter", async () => {
    const result = await run(
      [
        "threads",
        mailboxId,
        "--starred",
        "--after",
        "2026-10-01T00:00:00Z",
        "--before",
        "2026-10-07T12:30:00Z",
        "--json",
      ],
      { items: [], nextCursor: null },
    );
    expect(result.code, result.stderr).toBe(0);
    expect(Object.fromEntries(new URL(requests[0]!.path, apiUrl).searchParams)).toEqual({
      starred: "true",
      after: "2026-10-01T00:00:00.000Z",
      before: "2026-10-07T12:30:00.000Z",
    });
  });
  it("streams every quarantine page with --all", async () => {
    const result = await stream(
      ["spam", "list", mailboxId, "--all"],
      [
        { items: [held], nextCursor: cursorAt(messageId) },
        { items: [held], nextCursor: null },
      ],
    );
    expect(result.code, result.stderr).toBe(0);
    expect(result.items).toEqual([held, held]);
    expect(requests.map((request) => request.path)).toEqual([
      `/v1/mailboxes/${mailboxId}/spam/held`,
      `/v1/mailboxes/${mailboxId}/spam/held?cursor=${cursorAt(messageId)}`,
    ]);
  });
  it("requires JSONL before unbounded quarantine traversal", async () => {
    const result = await run(["spam", "list", mailboxId, "--all"], {});
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("all_requires_jsonl");
    expect(requests).toHaveLength(0);
  });
});

describe("mailbox commands on phone channels", () => {
  const templateId = "tmpl_1234567890123456";
  const whatsappEndpoint = {
    id: "mbxep_2234567890123456",
    channel: "whatsapp",
    address: "+14155550123",
    addressDisplay: "+1 415 555 0123",
    displayName: null,
    default: true,
    businessAccountId: "waba_1234567890123456",
  };
  const whatsappMailbox = { ...mailbox, endpoints: [endpoint, whatsappEndpoint] };
  const chatMessage = {
    id: messageId,
    channel: "whatsapp",
    threadId,
    conversationId: "conv_1234567890123456",
    direction: "inbound",
    from: { address: "+14155550100" },
    occurredAt: date,
    to: ["+14155550123"],
    text: "Is it in stock?",
    media: [{ type: "image", contentType: "image/png", filename: null, caption: "photo" }],
    template: null,
    summary: null,
    contextMessageId: null,
  };
  const body = () => requests[0]?.body;

  it("adds a WhatsApp endpoint and prints its business account", async () => {
    const result = await run(
      ["endpoints", "add", mailboxId, "--channel", "whatsapp", "--address", "+14155550123"],
      whatsappMailbox,
      201,
    );
    expect(result.code, result.stderr).toBe(0);
    assertRequest("POST", `/v1/mailboxes/${mailboxId}/endpoints`);
    expect(body()).toEqual({ channel: "whatsapp", address: "+14155550123" });
    expect(result.stdout).toContain("whatsapp: +1 415 555 0123");
    expect(result.stdout).toContain("business account waba_1234567890123456");
    const line = result.stdout.split("\n").find((l) => l.includes("whatsapp:"));
    expect(line).not.toContain("domain");
  });
  it("creates a mailbox on an SMS number", async () => {
    const result = await run(
      ["create", "--channel", "sms", "--address", "+14155550123", "--name", "Alerts", "--json"],
      mailbox,
      201,
    );
    expect(result.code, result.stderr).toBe(0);
    assertRequest("POST", "/v1/mailboxes");
    expect(body()).toEqual({
      endpoint: { channel: "sms", address: "+14155550123" },
      name: "Alerts",
    });
  });
  it("sends a WhatsApp template with its data and the idempotency key", async () => {
    const result = await run(
      [
        "send",
        mailboxId,
        "--channel",
        "whatsapp",
        "--to",
        "+14155550100",
        "--template",
        templateId,
        "--data",
        '{"name":"Ada"}',
        "--idempotency-key",
        "wa-1",
      ],
      receipt("accepted"),
    );
    expect(result.code, result.stderr).toBe(0);
    assertRequest("POST", `/v1/mailboxes/${mailboxId}/messages`);
    expect(requests[0]?.headers["idempotency-key"]).toBe("wa-1");
    expect(body()).toEqual({
      channel: "whatsapp",
      to: "+14155550100",
      templateId,
      templateData: { name: "Ada" },
    });
    expect(result.stdout).toContain("Send accepted");
  });
  for (const [args, code] of [
    [
      ["--channel", "sms", "--to", "+14155550100", "--template", templateId],
      "mailbox_chat_template",
    ],
    [["--channel", "whatsapp", "--to", "+14155550100"], "mailbox_chat_content_required"],
    [
      ["--channel", "whatsapp", "--to", "+14155550100", "--text", "x", "--subject", "s"],
      "mailbox_chat_recipient",
    ],
    [["--channel", "sms", "--to", "+14155550100", "--html", "<b>x</b>"], "mailbox_chat_html"],
    [["--to", "a@example.com", "--text", "x"], "mailbox_subject_required"],
    [
      ["--to", "a@example.com", "--subject", "s", "--template", templateId],
      "mailbox_template_channel",
    ],
  ] as const) {
    it(`refuses a send before any request: ${code}`, async () => {
      const result = await run(["send", mailboxId, ...args], {});
      expect(result.code).toBe(2);
      expect(result.stderr).toContain(code);
      expect(requests).toHaveLength(0);
    });
  }
  it("points a closed service window at a template", async () => {
    const result = await run(
      ["send", mailboxId, "--channel", "whatsapp", "--to", "+14155550100", "--text", "x", "--json"],
      {
        _tag: "WhatsAppServiceWindowClosedError",
        message: "The 24-hour service window closed. Send an approved template instead.",
        closedAt: date,
      },
      422,
    );
    expect(result.code).toBe(1);
    const error = JSON.parse(result.stderr);
    expect(error).toMatchObject({ reason: "WhatsAppServiceWindowClosedError", status: 422 });
    expect(error.next).toContain("--template");
  });
  it("names a disabled channel", async () => {
    const result = await run(
      ["send", mailboxId, "--channel", "sms", "--to", "+14155550100", "--text", "x", "--json"],
      { _tag: "FlagDisabledError", message: "Feature 'sms' is not enabled.", flag: "sms" },
      403,
    );
    expect(result.code).toBe(4);
    expect(JSON.parse(result.stderr).next).toContain("SMS is not enabled");
  });
  it("replies on a WhatsApp thread with a chat payload", async () => {
    requests = [];
    peeks = 0;
    repliedMessage = chatMessage;
    responses = [{ status: 202, body: receipt("queued") }];
    const result = await runCli(
      ["--no-env-file", runner, "mailboxes", "reply", mailboxId, messageId, "--text", "Yes"],
      {
        executable: "bun",
        configHome: home,
        env: { SAMVA_API_URL: apiUrl, SAMVA_API_KEY: "sk_test_mailbox" },
      },
    );
    expect(result.code, result.stderr).toBe(0);
    expect(peeks).toBe(1);
    assertRequest("POST", `/v1/mailboxes/${mailboxId}/messages/${messageId}/reply`);
    expect(body()).toEqual({ channel: "whatsapp", text: "Yes" });
  });
  it("replies with a template without reading the message first", async () => {
    const result = await run(
      ["reply", mailboxId, messageId, "--template", templateId, "--json"],
      receipt("queued"),
    );
    expect(result.code, result.stderr).toBe(0);
    expect(peeks).toBe(0);
    assertRequest("POST", `/v1/mailboxes/${mailboxId}/messages/${messageId}/reply`);
    expect(body()).toEqual({ channel: "whatsapp", templateId });
  });
  it("prints a chat message's text, media, and thread channel", async () => {
    const result = await run(["read", mailboxId, messageId], chatMessage);
    expect(result.code, result.stderr).toBe(0);
    for (const fact of ["Is it in stock?", "image — image/png", 'caption "photo"', "+14155550123"])
      expect(result.stdout).toContain(fact);
    expect(result.stdout).not.toContain("Subject");
  });
  it("lists a WhatsApp thread with its channel", async () => {
    const result = await run(["threads", mailboxId], {
      items: [{ ...thread, channel: "whatsapp", deliveredTo: null, subject: null }],
      nextCursor: null,
    });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("Channel");
    expect(result.stdout).toContain("whatsapp");
  });
});
