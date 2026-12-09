import { mkdtemp, rm } from "node:fs/promises";
import { type AddressInfo, createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";

import { runCli } from "./support/run-cli";

const number = {
  id: "wanum_aaaaaaaaaaaaaaaa",
  accountId: "waacct_aaaaaaaaaaaaaaaa",
  organizationId: "org_aaaaaaaaaaaaaaaa",
  namespaceId: null,
  phoneNumberId: "test-phone",
  tokenExpiresAt: null,
  webhookUrl: null,
  businessPortfolioId: null,
  businessAppConnectedAt: null,
  businessAppDisconnectedAt: null,
  businessAppDisconnectReason: null,
  contactsSyncRequestedAt: null,
  historySyncStatus: null,
  historySyncProgress: null,
  createdAt: "2026-11-30T09:00:00.000Z",
  updatedAt: "2026-11-30T09:00:00.000Z",
  phoneNumber: "+14155550123",
  phoneNumberDisplay: "+1 415 555 0123",
  displayName: "Acme",
  verificationStatus: "verified",
  credentialStatus: "active",
  sendingLock: { lockedAt: "2026-11-30T09:00:00.000Z", reason: "Account has been locked (131031)" },
  isDefault: true,
  isActive: true,
  qualityRating: "green",
  messagingLimit: "TIER_2K",
  currentLimit: 2000,
};
const message = {
  id: "msg_test",
  channel: "whatsapp",
  status: "delivered",
  waitReason: null,
  reviewExpectedAt: null,
  createdAt: "2026-10-24T00:00:00.000Z",
  updatedAt: "2026-10-24T01:00:00.000Z",
};
let body: unknown;
let status: number;
let requests: string[];
let configHome: string;
let origin: string;
let server: ReturnType<typeof createServer>;

beforeEach(async () => {
  body = { items: [number], nextCursor: null };
  status = 200;
  requests = [];
  configHome = await mkdtemp(join(tmpdir(), "samva-whatsapp-status-"));
  server = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    expect(req.headers["x-api-key"]).toBe("samva_sk_test_status");
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(configHome, { recursive: true, force: true });
});
const run = (args: string[]) =>
  runCli(["whatsapp", ...args], {
    configHome,
    env: { SAMVA_API_KEY: "samva_sk_test_status", SAMVA_API_URL: origin },
  });

it("requires confirmation and releases a number to the nominated organization", async () => {
  const numberId = "wanum_aaaaaaaaaaaaaaaa";
  const targetOrganizationId = "org_bbbbbbbbbbbbbbbb";
  const args = ["numbers", "release", numberId, "--to-organization", targetOrganizationId];
  const unconfirmed = await run(args);
  expect(unconfirmed.code).not.toBe(0);
  expect(requests).toEqual([]);
  body = { success: true };
  const released = await run([...args, "--yes"]);
  expect(released.code).toBe(0);
  expect(released.stdout).toContain(targetOrganizationId);
  expect(requests).toEqual([`POST /v1/whatsapp/numbers/${numberId}/release`]);
});

it("lists accounts separately from numbers", async () => {
  body = { items: [], nextCursor: null };
  const result = await run(["accounts", "list", "--json"]);
  expect(result.code, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({
    command: "whatsapp.accounts.list",
    data: body,
  });
  expect(requests).toEqual(["GET /v1/whatsapp/accounts"]);
});

describe("WhatsApp number listing", () => {
  it("prints each number's status, default marker, tier, and quality", async () => {
    body = {
      items: [
        number,
        {
          ...number,
          id: "wanum_bbbbbbbbbbbbbbbb",
          phoneNumber: "+14155550124",
          phoneNumberDisplay: "+1 415 555 0124",
          isDefault: false,
        },
      ],
      nextCursor: null,
    };
    const result = await run(["numbers", "list"]);
    expect(result.code).toBe(0);
    for (const value of [
      "+1 415 555 0123",
      "+1 415 555 0124",
      "Acme",
      "verified",
      "active",
      "Account has been locked (131031)",
      "Default",
      "yes",
      "no",
      "TIER_2K",
      "2000",
      "green",
    ])
      expect(result.stdout).toContain(value);
    expect(requests).toEqual(["GET /v1/whatsapp/numbers?limit=20"]);
  });
  it("succeeds for an empty organization and gives a connection step", async () => {
    body = { items: [], nextCursor: null };
    const result = await run(["numbers", "list"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("No WhatsApp numbers connected");
    expect(result.stdout).toContain("samva whatsapp setup-links create");
    const json = await run(["numbers", "list", "--json"]);
    expect(json.code).toBe(0);
    expect(JSON.parse(json.stdout)).toEqual({
      schemaVersion: 1,
      type: "result",
      command: "whatsapp.numbers.list",
      data: body,
    });
  });
  it("returns the number page as JSON", async () => {
    body = {
      items: [number],
      nextCursor: null,
    };
    const result = await run(["numbers", "list", "--json"]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      schemaVersion: 1,
      type: "result",
      command: "whatsapp.numbers.list",
      data: { items: [number], nextCursor: null },
    });
  });
  it("passes the current cursor and prints the continuation", async () => {
    body = {
      items: [number],
      nextCursor: "following",
    };
    const result = await run(["numbers", "list", "--cursor", "previous", "--limit", "1"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Next cursor");
    expect(result.stdout).toContain("following");
    expect(requests).toEqual(["GET /v1/whatsapp/numbers?limit=1&cursor=previous"]);
  });
  it("rejects a malformed number response", async () => {
    body = { items: [{}], nextCursor: null };
    const result = await run(["numbers", "list", "--json"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Could not list WhatsApp numbers");
  });
});

describe("WhatsApp message status", () => {
  it("reads the canonical message lifecycle in human and JSON modes", async () => {
    body = message;
    const human = await run(["message", "status", "msg_test"]);
    expect(human.code).toBe(0);
    expect(human.stdout).toContain("delivered");
    const result = await run(["message", "status", "msg_test", "--json"]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      schemaVersion: 1,
      type: "result",
      command: "whatsapp.message.status",
      data: message,
    });
    expect(requests).toEqual(["GET /v1/messages/msg_test", "GET /v1/messages/msg_test"]);
  });
  it("refuses a message from another channel", async () => {
    body = { ...message, channel: "email" };
    const result = await run(["message", "status", "msg_test", "--json"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("not a WhatsApp message");
  });
});
