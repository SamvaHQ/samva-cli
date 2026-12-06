import { describe, expect, it } from "@effect/vitest";

import {
  makeMailboxCliFixture,
  runner,
  mailboxId,
  messageId,
  threadId,
  date,
  endpoint,
  mailbox,
  thread,
  receipt,
} from "./mailboxes-fixture";
import { runCli } from "./support/run-cli";

const { run, assertRequest, state: mailboxState } = makeMailboxCliFixture();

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
  const body = () => mailboxState.requests[0]?.body;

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
    expect(mailboxState.requests[0]?.headers["idempotency-key"]).toBe("wa-1");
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
      expect(mailboxState.requests).toHaveLength(0);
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
    mailboxState.requests = [];
    mailboxState.peeks = 0;
    mailboxState.repliedMessage = chatMessage;
    mailboxState.responses = [{ status: 202, body: receipt("queued") }];
    const result = await runCli(
      ["--no-env-file", runner, "mailboxes", "reply", mailboxId, messageId, "--text", "Yes"],
      {
        executable: "bun",
        configHome: mailboxState.home,
        env: { SAMVA_API_URL: mailboxState.apiUrl, SAMVA_API_KEY: "sk_test_mailbox" },
      },
    );
    expect(result.code, result.stderr).toBe(0);
    expect(mailboxState.peeks).toBe(1);
    assertRequest("POST", `/v1/mailboxes/${mailboxId}/messages/${messageId}/reply`);
    expect(body()).toEqual({ channel: "whatsapp", text: "Yes" });
  });
  it("replies with a template without reading the message first", async () => {
    const result = await run(
      ["reply", mailboxId, messageId, "--template", templateId, "--json"],
      receipt("queued"),
    );
    expect(result.code, result.stderr).toBe(0);
    expect(mailboxState.peeks).toBe(0);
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
