import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, expect } from "@effect/vitest";
import { Cursor } from "@samva/core/shared/cursor";
import { Predicate, Schema } from "effect";

import { createTestServer } from "./support/http-server";
import { runCli } from "./support/run-cli";

// Never called: puts the spawned entry in this file's import graph for `vitest --changed`.
void (() => import("./oauth-runner.ts"));
void (() => import("./support/tty-runner.ts"));

export const runner = fileURLToPath(new URL("./oauth-runner.ts", import.meta.url));
export const mailboxId = "mbx_1234567890123456";
export const messageId = "msg_1234567890123456";
export const threadId = "thread_1234567890123456";
export const draftId = "mdraft_1234567890123456";
export const mailUrl = `https://mail.samva.dev/acme/${mailboxId}?thread=${threadId}`;
const whoami = {
  organization: {
    id: "org_1234567890123456",
    slug: "acme",
    name: "Acme",
    hostedAddresses: [{ address: "acme@samva.email", available: false, sendable: true }],
  },
  credential: {
    type: "user",
    user: { id: "user_123", name: "Owner", email: "owner@example.com" },
    role: "owner",
  },
};
export const actionId = "mbxact_1234567890123456";
export const date = "2026-10-06T00:00:00.000Z";
export const emailDraft = {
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
  forwarded: null,
  quotedMessage: null,
  bodyKind: "composed",
};
export const reviewRound = 2;
export const endpoint = {
  id: "mbxep_1234567890123456",
  channel: "email",
  address: "acme@samva.email",
  source: "samvaHosted",
  sendingStatus: "pending",
  domainId: null,
  displayName: null,
  default: true,
};
export const summary = {
  id: mailboxId,
  kind: "shared",
  owner: null,
  namespaceId: null,
  slug: "support",
  name: "Support",
  status: "active",
  primaryAddress: "acme@samva.email",
  sendingStatus: "pending",
  createdAt: date,
};
export const mailbox = {
  ...summary,
  description: null,
  metadata: {},
  endpoints: [endpoint],
  updatedAt: date,
};
export const message = {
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
export const replyTargetSummary = {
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
export const held = {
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
export const discarded = { ...held, releasedAt: null, threadId: null, discardedAt: date };
export const thread = {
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
export const receipt = (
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
export const cursorAt = (id: string) =>
  Schema.encodeSync(Cursor)({ at: "2026-10-06T00:00:00.000000Z", id });
export const action = {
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
export const newScenarios = [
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
export const scenarios = [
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

const repliedMessagePath = `/v1/mailboxes/${mailboxId}/messages/${messageId}`;

export const makeMailboxCliFixture = () => {
  const state: {
    requests: RequestRecord[];
    responses: { status: number; body?: unknown }[];
    repliedMessage: unknown;
    peeks: number;
    identityRequests: RequestRecord[];
    home: string;
    apiUrl: string;
  } = {
    requests: [],
    responses: [],
    repliedMessage: undefined,
    peeks: 0,
    identityRequests: [],
    home: "",
    apiUrl: "",
  };

  const server = createTestServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    if (req.method === "GET" && req.url === "/v1/whoami") {
      state.identityRequests.push({
        method: req.method,
        path: req.url,
        headers: req.headers,
        body: undefined,
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(whoami));
      return;
    }
    if (
      state.repliedMessage !== undefined &&
      req.method === "GET" &&
      req.url === repliedMessagePath
    ) {
      state.peeks += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(state.repliedMessage));
      return;
    }
    state.requests.push({
      method: req.method!,
      path: req.url!,
      headers: req.headers,
      body: raw ? JSON.parse(raw) : undefined,
    });
    const response = state.responses.shift();
    res.writeHead(response?.status ?? 500, { "content-type": "application/json" });
    res.end(response?.body === undefined ? "" : JSON.stringify(response.body));
  });
  beforeAll(async () => {
    state.home = await mkdtemp(join(tmpdir(), "samva-mailboxes-"));
    await mkdir(join(state.home, "samva"));
    await writeFile(
      join(state.home, "samva", "config.json"),
      JSON.stringify({
        version: 2,
        profiles: { default: { credentialIdentity: "oauth", orgSlug: "acme" } },
      }),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const serverAddress = server.address();
    if (!serverAddress || typeof serverAddress === "string") throw new Error("Missing HTTP port");
    state.apiUrl = `http://127.0.0.1:${serverAddress.port}`;
  });
  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await rm(state.home, { recursive: true });
  });
  const run = async (
    args: string[],
    body: unknown,
    status?: number,
    oauth = false,
    attempts = 1,
  ) => {
    state.requests = [];
    state.peeks = 0;
    state.identityRequests = [];
    state.repliedMessage = args[0] === "reply" ? message : undefined;
    const responseStatus = status ?? (Predicate.isObject(body) && "actionId" in body ? 202 : 200);
    state.responses = Array.from({ length: attempts }, () => ({ body, status: responseStatus }));
    return runCli(["--no-env-file", runner, "mailboxes", ...args], {
      executable: "bun",
      configHome: state.home,
      env: { SAMVA_API_URL: state.apiUrl, ...(oauth ? {} : { SAMVA_API_KEY: "sk_test_mailbox" }) },
    });
  };
  const assertRequest = (method: string, path: string, oauth = false) => {
    expect(state.requests).toHaveLength(1);
    expect(state.requests[0]?.method).toBe(method);
    expect(state.requests[0]?.path).toBe(path);
    expect(state.requests[0]?.headers["x-samva-client"]).toMatch(/^cli\//);
    if (oauth) {
      expect(state.requests[0]?.headers.authorization).toBe("Bearer oauth-test-token");
      expect(state.requests[0]?.headers["x-org-slug"]).toBe("acme");
      expect(state.requests[0]?.headers["x-api-key"]).toBeUndefined();
    } else {
      expect(state.requests[0]?.headers["x-api-key"]).toBe("sk_test_mailbox");
      expect(state.requests[0]?.headers.authorization).toBeUndefined();
      expect(state.requests[0]?.headers["x-org-slug"]).toBeUndefined();
    }
  };

  return { state, run, assertRequest };
};
