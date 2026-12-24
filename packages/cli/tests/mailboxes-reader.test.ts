import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "@effect/vitest";

import {
  makeMailboxCliFixture,
  runner,
  mailboxId,
  messageId,
  threadId,
  draftId,
  mailUrl,
  actionId,
  date,
  emailDraft,
  message,
  replyTargetSummary,
  thread,
  receipt,
  cursorAt,
} from "./mailboxes-fixture";
import { runCli } from "./support/run-cli";

const { run, assertRequest, state: mailboxState } = makeMailboxCliFixture();

describe("mailbox command HTTP contracts", () => {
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
    const url = new URL(mailboxState.requests[0]!.path, mailboxState.apiUrl);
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
  it("requests reply evidence only when asked and preserves it in JSON and human output", async () => {
    const replyEvidence = {
      waitingOn: "them",
      reason: "outbound",
      authoredByCaller: true,
      latestMessageId: messageId,
      outboundMessageId: messageId,
      version: "a".repeat(64),
    };
    const mailbox = { id: mailboxId, address: "sales@example.com", kind: "shared" };
    const pendingReply = { state: "approvalRequired" };
    const page = { items: [{ ...thread, mailbox, replyEvidence, pendingReply }], nextCursor: null };
    const args = ["all-threads", "--folder", "sent", "--include-reply-evidence"];
    const json = await run([...args, "--json"], page);
    expect(json.code, json.stderr).toBe(0);
    const url = new URL(mailboxState.requests[0]!.path, mailboxState.apiUrl);
    expect(url.searchParams.get("includeReplyEvidence")).toBe("true");
    expect(JSON.parse(json.stdout)).toEqual(page);
    const human = await run(args, page);
    expect(human.code, human.stderr).toBe(0);
    expect(human.stdout).toContain("Waiting on");
    expect(human.stdout).toContain(messageId);
    expect(human.stdout).toMatch(/Reply waiting:?\s+needs approval/u);
  });
  it.each([["threads", mailboxId], ["all-threads"]])(
    "forwards wake order from %s",
    async (...command) => {
      const result = await run([...command, "--snoozed", "--order", "wake", "--json"], {
        items: [],
        nextCursor: null,
      });
      expect(result.code, result.stderr).toBe(0);
      const url = new URL(mailboxState.requests[0]!.path, mailboxState.apiUrl);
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
    expect(mailboxState.requests).toHaveLength(0);
  });
  it("streams thread pages with JSONL", async () => {
    mailboxState.requests = [];
    mailboxState.responses = [
      { status: 200, body: { items: [thread], nextCursor: cursorAt(threadId) } },
      { status: 200, body: { items: [thread], nextCursor: null } },
    ];
    const result = await runCli(
      ["--no-env-file", runner, "mailboxes", "threads", mailboxId, "--all", "--jsonl"],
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
        .map((line) => JSON.parse(line).data),
    ).toEqual([thread, thread]);
    expect(mailboxState.requests[1]?.path).toBe(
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
    expect(mailboxState.requests).toMatchObject([
      {
        method: "GET",
        path: `/v1/mailboxes/${mailboxId}/threads/${threadId}/content`,
        headers: { authorization: "Bearer oauth-test-token", "x-org-slug": "linked-org" },
      },
    ]);
    const next = await run(["read", mailboxId, messageId, "--json"], message, 200, true);
    expect(next.code, next.stderr).toBe(0);
    expect(mailboxState.requests[0]?.headers["x-org-slug"]).toBe("acme");
  });

  it("checks the key's organization before accessing a thread link", async () => {
    const result = await run(["read", mailUrl.replace("/acme/", "/other-org/"), "--json"], {});
    expect(result.code).toBe(4);
    expect(JSON.parse(result.stderr)).toMatchObject({
      reason: "api_key_org_mismatch",
      message: expect.stringContaining("other-org"),
    });
    expect(mailboxState.identityRequests).toHaveLength(1);
    expect(mailboxState.identityRequests[0]?.headers["x-api-key"]).toBe("sk_test_mailbox");
    expect(mailboxState.requests).toEqual([]);
  });

  for (const mode of ["human", "json", "all"] as const) {
    it(`reads thread content with ${mode} output and stays plain on a pipe`, async () => {
      mailboxState.requests = [];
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
      mailboxState.responses = [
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
          configHome: mailboxState.home,
          env: {
            SAMVA_API_URL: mailboxState.apiUrl,
            SAMVA_API_KEY: "sk_test_mailbox",
            PAGER: "printf PAGER_RAN",
          },
        },
      );
      expect(result.code, result.stderr).toBe(0);
      expect(mailboxState.requests.map(({ path }) => path)).toEqual([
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
      mailboxState.responses = [{ status: 200, body: { items: [message], nextCursor: null } }];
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
          configHome: mailboxState.home,
          env: {
            SAMVA_API_URL: mailboxState.apiUrl,
            SAMVA_API_KEY: "sk_test_mailbox",
            PAGER: "printf 'PAGER_RAN\\n'; cat",
          },
        },
      );
      expect(result.code, result.stderr || result.stdout).toBe(0);
      expect(result.stdout.includes("PAGER_RAN"), result.stdout).toBe(!noInput);
      expect(result.stdout).toContain("New text");
      expect(result.stdout.trimEnd()).toMatch(/URL: https:\/\/mail\.samva\.dev\//u);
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
    expect(mailboxState.requests[0]?.body).toEqual({
      to: ["you@example.com"],
      cc: ["team@example.com"],
      subject: "Hello",
      text: "Hi",
    });
    expect(result.stdout).toContain(draftId);
    expect(
      result.stdout.trimEnd().endsWith(`https://mail.samva.dev/acme/${mailboxId}?draft=${draftId}`),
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
    expect(mailboxState.peeks).toBe(0);
    expect(mailboxState.requests[0]?.body).toEqual({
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
    expect(mailboxState.requests[0]?.body).toEqual({ channel: "sms", to: number, text: "Hi" });
    expect(JSON.parse(result.stdout)).toMatchObject({
      id: draftId,
      channel: "sms",
      url: `https://mail.samva.dev/acme/${mailboxId}?draft=${draftId}`,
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
    mailboxState.requests = [];
    mailboxState.repliedMessage = undefined;
    mailboxState.responses = [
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
      {
        executable: "bun",
        configHome: mailboxState.home,
        env: { SAMVA_API_URL: mailboxState.apiUrl, SAMVA_ORG: "env-org" },
      },
    );
    expect(result.code, result.stderr).toBe(0);
    expect(
      mailboxState.requests.map(({ method, path, headers }) => [
        method,
        path,
        headers["x-org-slug"],
      ]),
    ).toEqual([
      ["GET", messagesPath, "linked-org"],
      ["GET", `${messagesPath}&cursor=${cursor}`, "linked-org"],
      ["GET", `${messagesPath}&cursor=${nextCursor}`, "linked-org"],
      ["POST", `/v1/mailboxes/${mailboxId}/drafts`, "linked-org"],
    ]);
    expect(mailboxState.requests.at(-1)?.body).toEqual({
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
    mailboxState.requests = [];
    mailboxState.repliedMessage = undefined;
    mailboxState.responses = cursors.map((nextCursor) => ({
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
      {
        executable: "bun",
        configHome: mailboxState.home,
        env: { SAMVA_API_URL: mailboxState.apiUrl },
      },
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
    expect(mailboxState.requests.map(({ method, path }) => [method, path])).toEqual([
      ["GET", messagesPath],
      ["GET", `${messagesPath}&cursor=${cursors[0]}`],
      ["GET", `${messagesPath}&cursor=${cursors[1]}`],
    ]);
  });

  it("previews draft bodies and reply resolution without credentials or requests", async () => {
    mailboxState.requests = [];
    mailboxState.identityRequests = [];
    const configHome = join(mailboxState.home, "no-credentials");
    const preview = (args: string[]) =>
      runCli(["mailboxes", ...args, "--draft", "--dry-run"], {
        configHome,
        env: { SAMVA_API_URL: mailboxState.apiUrl },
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
    expect(mailboxState.requests).toEqual([]);
    expect(mailboxState.identityRequests).toEqual([]);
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
    expect(mailboxState.requests[0]?.headers["idempotency-key"]).toBe("send-1");
    expect(mailboxState.requests[0]?.body).toEqual({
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
      expect(mailboxState.requests[0]?.headers["idempotency-key"]).toBe("reply-1");
      expect(mailboxState.requests[0]?.body).toEqual({ html: "<p>Thanks</p>" });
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
    expect(mailboxState.requests[0]?.headers["idempotency-key"]).toBe("original-key");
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
      expect(mailboxState.requests).toHaveLength(0);
    });
  }
});
