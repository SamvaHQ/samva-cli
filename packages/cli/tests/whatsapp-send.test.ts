import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "@effect/vitest";

import { createTestServer } from "./support/http-server";
import { runCli } from "./support/run-cli";

const conversationId = "conv_01j8k5p7q9r2s4t6v8wx";
const contactId = "contact_01j8k5p7q9r2s4t6v8wx";
const receipt = {
  id: "msg_01j8k5p7q9r2s4t6v8wx",
  status: "queued",
  waitReason: null,
  reviewExpectedAt: null,
  createdAt: "2026-12-01T00:00:00.000Z",
};
const requests: Array<{ method: string; path: string; body: unknown }> = [];
let reply: { status: number; body: unknown } = { status: 201, body: receipt };
let configHome = "";
let apiUrl = "";
const server = createTestServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  requests.push({
    method: request.method!,
    path: request.url!,
    body: body ? JSON.parse(body) : undefined,
  });
  response.writeHead(reply.status, { "content-type": "application/json" });
  response.end(JSON.stringify(reply.body));
});
beforeAll(async () => {
  configHome = await mkdtemp(join(tmpdir(), "samva-whatsapp-send-"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.close();
  await rm(configHome, { recursive: true, force: true });
});
beforeEach(() => {
  requests.length = 0;
  reply = { status: 201, body: receipt };
});
const run = (args: ReadonlyArray<string>) =>
  runCli(["whatsapp", "send", ...args], {
    configHome,
    env: { SAMVA_API_URL: apiUrl, SAMVA_API_KEY: "sk_test_whatsapp_send" },
  });

describe("samva whatsapp send at the request boundary", () => {
  it("sends to a phone number with no conversation, as before", async () => {
    const result = await run(["--to", "+14155550123", "--text", "Hi", "--json"]);
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).data).toEqual(receipt);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ method: "POST", path: "/v1/messages" });
    expect(requests[0]!.body).toEqual({
      channel: "whatsapp",
      to: [{ phone: "+14155550123" }],
      whatsapp: { text: "Hi" },
    });
  });

  it("passes the E.164 sending number to the API for raw WhatsApp content", async () => {
    const result = await run([
      "--from",
      "+14155550124",
      "--to",
      "+14155550123",
      "--content",
      '{"text":"Hi"}',
      "--json",
    ]);
    expect(result.code, result.stderr).toBe(0);
    expect(requests[0]!.body).toEqual({
      channel: "whatsapp",
      from: "+14155550124",
      to: [{ phone: "+14155550123" }],
      whatsapp: { text: "Hi" },
    });
  });

  it("replies in a conversation to a contact, so the API sends from that namespace's number", async () => {
    const result = await run([
      "--conversation",
      conversationId,
      "--contact",
      contactId,
      "--text",
      "On it.",
      "--json",
    ]);
    expect(result.code, result.stderr).toBe(0);
    expect(requests[0]!.body).toEqual({
      channel: "whatsapp",
      to: [{ contactId }],
      conversationId,
      whatsapp: { text: "On it." },
    });
  });

  it("joins a conversation with a phone recipient", async () => {
    const result = await run([
      "--to",
      "+14155550123",
      "--conversation",
      conversationId,
      "--template",
      "order-shipped",
      "--json",
    ]);
    expect(result.code, result.stderr).toBe(0);
    expect(requests[0]!.body).toEqual({
      channel: "whatsapp",
      to: [{ phone: "+14155550123" }],
      conversationId,
      whatsapp: { templateSlug: "order-shipped" },
    });
  });

  it("surfaces the API's refusal when an organization's only number sits in a namespace", async () => {
    reply = {
      status: 422,
      body: {
        _tag: "ValidationError",
        message:
          "No active default WhatsApp business account configured. Connect a WhatsApp business number in settings.",
      },
    };
    const result = await run(["--to", "+14155550123", "--text", "Hi", "--json"]);
    expect(result.code).not.toBe(0);
    expect(result.stdout + result.stderr).toContain("No active default WhatsApp business account");
  });

  it.each([
    [["--text", "Hi"], "Name the recipient"],
    [["--to", "+14155550123", "--contact", contactId, "--text", "Hi"], "not both"],
    [["--to", "4155550123", "--text", "Hi"], "E.164"],
    [["--from", "123456789012345", "--to", "+14155550123", "--text", "Hi"], "from"],
    [["--contact", "ct_nope", "--text", "Hi"], "contact_"],
    [["--to", "+14155550123", "--conversation", "conversation-1", "--text", "Hi"], "conv_"],
  ])("refuses %j before any request", async (args, message) => {
    const result = await run([...args, "--json"]);
    expect(result.code).not.toBe(0);
    expect(result.stdout + result.stderr).toContain(message);
    expect(requests).toEqual([]);
  });
});
