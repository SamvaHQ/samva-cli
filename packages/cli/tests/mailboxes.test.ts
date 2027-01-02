import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "@effect/vitest";

import {
  makeMailboxCliFixture,
  runner,
  mailboxId,
  messageId,
  threadId,
  mailUrl,
  actionId,
  date,
  reviewRound,
  endpoint,
  summary,
  mailbox,
  message,
  discarded,
  thread,
  receipt,
  cursorAt,
  action,
  newScenarios,
  scenarios,
} from "./mailboxes-fixture";
import { runCli } from "./support/run-cli";

const { run, assertRequest, state: mailboxState } = makeMailboxCliFixture();

describe("mailbox command HTTP contracts", () => {
  it("requires confirmation and sends one request for permanent Trash and Spam operations", async () => {
    const remove = ["threads", "delete", mailboxId, threadId];
    const empty = ["trash", "empty", mailboxId];
    const emptySpam = ["spam", "empty", mailboxId];
    for (const args of [remove, empty, emptySpam]) {
      const refused = await run([...args, "--json"], undefined);
      expect(refused.code).not.toBe(0);
      expect(refused.stderr).toContain("--yes");
      expect(mailboxState.requests).toEqual([]);
      const preview = await run([...args, "--dry-run", "--json"], undefined);
      expect(preview.code, preview.stderr).toBe(0);
      expect(mailboxState.requests).toEqual([]);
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
        expect(mailboxState.requests).toEqual([]);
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
      expect(mailboxState.requests[0]?.body).toMatchObject({ reviewRound });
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
      "--acknowledge",
      messageId,
      "--yes",
    ];
    const result = await run(args, { ...action, state: "accepted", send: receipt("accepted") });
    expect(result.code, result.stderr).toBe(0);
    expect(mailboxState.requests[0]?.body).toEqual({
      reviewRound,
      edits: { text: "Reviewed reply" },
      acknowledgedMessageId: messageId,
    });
    const preview = await run([...args, "--dry-run", "--json"], undefined);
    expect(preview.code, preview.stderr).toBe(0);
    expect(JSON.parse(preview.stdout)).toMatchObject({
      reviewRound,
      edits: { text: "Reviewed reply" },
      acknowledgedMessageId: messageId,
    });
    expect(mailboxState.requests).toEqual([]);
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
    expect(mailboxState.requests[0]?.body).toEqual({ reviewRound, always: true });
    const preview = await run([...args, "--dry-run", "--json"], undefined);
    expect(preview.code, preview.stderr).toBe(0);
    expect(JSON.parse(preview.stdout)).toMatchObject({ reviewRound, always: true });
    expect(mailboxState.requests).toEqual([]);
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
    expect(mailboxState.requests).toHaveLength(0);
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
    expect(mailboxState.requests).toHaveLength(0);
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
        expect(mailboxState.requests[0]?.body).toEqual({ done: true, closed: true });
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
      body: { _tag: "RateLimitedError", message: "Too many sends", retryAfterSeconds: 1 },
      status: 429,
      exit: 1,
      next: "Wait 1 seconds before retrying.",
    },
    {
      body: {
        _tag: "SenderNotReadyError",
        message: "Sender is getting ready",
        sender: "acme@samva.email",
        retryAfterSeconds: 2,
      },
      status: 503,
      exit: 1,
      next: "Wait 2 seconds before retrying.",
    },
    {
      body: {
        _tag: "SenderNotReadyError",
        message: "Sender is getting ready",
        sender: "acme@samva.email",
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
          expect(mailboxState.requests).toHaveLength(attempts);
          if (attempts > 1) {
            const key = mailboxState.requests[0]?.headers["idempotency-key"];
            expect(key).toEqual(expect.any(String));
            for (const request of mailboxState.requests) {
              expect(request.headers["idempotency-key"]).toBe(key);
              expect(request.body).toEqual(mailboxState.requests[0]?.body);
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
    expect(mailboxState.requests[0]?.body).toEqual(patch);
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
      expect(mailboxState.requests).toHaveLength(0);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("mailbox_update_");
    });
  }
  it("reads mailbox update patches from @file", async () => {
    const path = join(mailboxState.home, "patch.json");
    await writeFile(path, '{"name":"From file"}');
    const result = await run(["update", mailboxId, "--data", `@${path}`, "--json"], mailbox);
    expect(result.code, result.stderr).toBe(0);
    expect(mailboxState.requests[0]?.body).toEqual({ name: "From file" });
  });
  for (const data of ["@", "@/missing/mailbox-patch.json"]) {
    it(`rejects unavailable update file ${data}`, async () => {
      const result = await run(["update", mailboxId, "--data", data, "--json"], undefined);
      expect(result.code, result.stderr).toBe(2);
      expect(mailboxState.requests).toHaveLength(0);
      expect(result.stderr).toContain(data === "@" ? "missing_data_file" : "data_file_unreadable");
    });
  }
  it("previews settings without making a request", async () => {
    const result = await run(
      ["update", mailboxId, "--data", '{"name":"Inbox"}', "--dry-run", "--json"],
      undefined,
    );
    expect(result.code, result.stderr).toBe(0);
    expect(mailboxState.requests).toHaveLength(0);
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
    const url = new URL(mailboxState.requests[0]!.path, mailboxState.apiUrl);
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
    mailboxState.requests = [];
    mailboxState.responses = [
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
        configHome: mailboxState.home,
        env: { SAMVA_API_URL: mailboxState.apiUrl, SAMVA_API_KEY: "sk_test_mailbox" },
      },
    );
    expect(result.code, result.stderr).toBe(0);
    expect(
      result.stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line).data.id),
    ).toEqual([actionId, "mbxact_6543210987654321"]);
    const next = new URL(mailboxState.requests[1]!.path, mailboxState.apiUrl);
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
    expect(mailboxState.requests[0]?.body).toEqual({ reviewRound, reason: "Wrong recipient" });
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
    expect(mailboxState.requests[0]?.body).toEqual({ reviewRound, reason: "Denied by reviewer." });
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
      expect(mailboxState.requests).toHaveLength(0);
    });
    it(`previews ${args.slice(0, 2).join(" ")} without making a request`, async () => {
      const result = await run([...args, "--dry-run", "--json"], undefined);
      expect(result.code, result.stderr).toBe(0);
      expect(mailboxState.requests).toHaveLength(0);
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
    expect(mailboxState.requests[0]?.headers["idempotency-key"]).toBe("create-once");
    expect(mailboxState.requests[0]?.body).toEqual({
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
    expect(mailboxState.requests[0]?.body).toEqual({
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
        "billing@acme.com",
        "--display-name",
        "Billing",
        "--json",
      ],
      mailbox,
      201,
    );
    expect(result.code, result.stderr).toBe(0);
    assertRequest("POST", `/v1/mailboxes/${mailboxId}/endpoints`);
    expect(mailboxState.requests[0]?.body).toEqual({
      channel: "email",
      address: "billing@acme.com",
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
    expect(mailboxState.requests[0]?.body).toEqual({ displayName: "Billing", default: true });
    expect(JSON.parse(named.stdout)).toEqual(mailbox);
    mailboxState.requests.length = 0;
    const cleared = await run(
      ["endpoints", "update", mailboxId, endpoint.id, "--clear-display-name", "--json"],
      mailbox,
    );
    expect(cleared.code, cleared.stderr).toBe(0);
    expect(mailboxState.requests[0]?.body).toEqual({ displayName: null });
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
    expect(mailboxState.requests).toHaveLength(0);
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
    expect(mailboxState.requests).toHaveLength(0);
  });
  it("removes an endpoint with --yes and refuses without it outside a terminal", async () => {
    const refused = await run(["endpoints", "remove", mailboxId, endpoint.id, "--json"], undefined);
    expect(refused.code).toBe(2);
    expect(mailboxState.requests).toHaveLength(0);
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
    expect(mailboxState.requests).toHaveLength(0);
    expect(JSON.parse(result.stdout)).toEqual({
      dryRun: true,
      action: "mailboxes.remove",
      id: mailboxId,
    });
  });
  it("refuses an unconfirmed removal in non-interactive mode", async () => {
    const result = await run(["remove", mailboxId, "--json"], undefined);
    expect(result.code).toBe(2);
    expect(mailboxState.requests).toHaveLength(0);
    expect(result.stderr).toContain("confirmation_required");
  });
});
