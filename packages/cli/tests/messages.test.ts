import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "@effect/vitest";

import {
  classifyMessageLifecycle,
  lifecycleOf,
  projectMessage,
  waitingLine,
} from "../src/commands/messages";
import { createTestServer } from "./support/http-server";
import { runCli } from "./support/run-cli";

const classify = (status: string, deliveries: ReadonlyArray<string> = []) =>
  classifyMessageLifecycle({
    status,
    deliveries: deliveries.map((deliveryStatus) => ({ status: deliveryStatus })),
  });

describe("message lifecycle classification", () => {
  it.each(["delivered", "read"])("treats %s as success", (status) => {
    expect(classify(status)).toBe("success");
  });

  it.each(["failed", "bounced", "complained"])("treats %s as failure", (status) => {
    expect(classify(status)).toBe("failure");
  });

  it("keeps sent and queued messages pending", () => {
    expect(classify("sent")).toBe("pending");
    expect(classify("queued", ["sent"])).toBe("pending");
  });

  it("lets any recipient failure override a successful recipient", () => {
    expect(classify("sent", ["delivered", "bounced"])).toBe("failure");
    expect(classify("delivered", ["delivered", "failed"])).toBe("failure");
  });

  it("does not finish while any recipient remains pending", () => {
    expect(classify("sent", ["delivered", "sent"])).toBe("pending");
  });
});

describe("message waiting line", () => {
  it("names a content review with the time Samva expects to decide it", () => {
    expect(
      waitingLine({ waitReason: "content-review", reviewExpectedAt: "2026-09-25T14:00:00.000Z" }),
    ).toBe("Samva's review of this email's content (expected by 2026-09-25T14:00:00.000Z)");
  });

  it("names any other wait without a time", () => {
    expect(waitingLine({ waitReason: "sending-paused", reviewExpectedAt: null })).toBe(
      "sending to resume",
    );
  });

  it("says a send held by email review goes out once Samva approves the organization", () => {
    expect(waitingLine({ waitReason: "onboarding-review", reviewExpectedAt: null })).toBe(
      "Samva's review of the organization; it sends once the review approves it",
    );
  });

  it("is absent when nothing holds the message", () => {
    expect(waitingLine({ waitReason: null, reviewExpectedAt: null })).toBeNull();
  });
});

describe("ordered message lifecycle", () => {
  const createdAt = "2026-12-12T00:00:00.000Z";
  const rootId = "msg_01j8k5p7q9r2s4t6v8wx";
  const primary = {
    id: "msg_01j8k5p7q9r2s4t6v8ww",
    channel: "whatsapp",
    status: "failed",
    errorCode: "recipient-unreachable",
    confirmedCredits: null,
    estimatedProviderCost: null,
    postedProviderCharge: null,
  } as const;

  it.each([
    ["pending", "pending"],
    ["delivered", "success"],
    ["undelivered", "failure"],
    ["unconfirmed", "unconfirmed"],
  ] as const)("uses the overall %s result even after the primary fails", (status, outcome) => {
    const message = {
      kind: "ordered",
      id: rootId,
      direction: "outbound",
      contactId: "contact_01j8k5p7q9r2s4t6v8wx",
      templateFamilyId: "tfam_01j8k5p7q9r2s4t6v8wx",
      status,
      deliveredVia: status === "delivered" ? "email" : null,
      createdAt,
      updatedAt: createdAt,
      deadline: "2026-12-12T00:05:00.000Z",
      revision: 1,
      attempts: [primary],
      confirmedCredits: null,
      postedProviderCharges: [],
    } as const;
    const deliveries = { kind: "ordered", id: rootId, status, attempts: [] } as const;
    expect(lifecycleOf({ message, deliveries })).toBe(outcome);
    expect(projectMessage({ message, deliveries })).toMatchObject({
      kind: "ordered",
      id: rootId,
      status,
      attempts: [primary],
    });
  });
});

it("submits ordered messages from CLI stdin and refuses a missing deadline before sending", async () => {
  const accepted = {
    kind: "ordered",
    id: "msg_01j8k5p7q9r2s4t6v8wx",
    status: "pending",
    attempts: [],
    createdAt: "2026-12-12T00:00:00.000Z",
  };
  const input = {
    to: [{ contactId: "contact_01j8k5p7q9r2s4t6v8wx" }],
    templateFamilyId: "tfam_01j8k5p7q9r2s4t6v8wx",
    templateData: {},
    delivery: ["whatsapp", "email"],
  };
  const requests: Array<unknown> = [];
  const server = createTestServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    requests.push({
      path: request.url,
      method: request.method,
      key: request.headers["idempotency-key"],
      body: JSON.parse(body),
    });
    response.writeHead(201, { "content-type": "application/json" });
    response.end(JSON.stringify(accepted));
  });
  const configHome = await mkdtemp(join(tmpdir(), "samva-messages-send-"));
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    const run = (body: unknown) =>
      runCli(["messages", "send", "--data", "-", "--idempotency-key", "order:115", "--json"], {
        configHome,
        stdin: JSON.stringify(body),
        env: { SAMVA_API_URL: `http://127.0.0.1:${port}`, SAMVA_API_KEY: "sk_test_ordered_send" },
      });
    const invalid = await run(input);
    expect(invalid.code).toBe(2);
    expect(requests).toEqual([]);
    const payload = { ...input, timeoutSeconds: 180 };
    const result = await run(payload);
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).data).toEqual(accepted);
    expect(requests).toEqual([
      { path: "/v1/messages", method: "POST", key: "order:115", body: payload },
    ]);
  } finally {
    server.close();
    await rm(configHome, { recursive: true, force: true });
  }
});
