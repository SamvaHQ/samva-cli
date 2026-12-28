import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "@effect/vitest";
import { CampaignResponse, CampaignRunResponse } from "@samva/contracts/campaigns/group";
import * as Schema from "effect/Schema";

import { createTestServer } from "./support/http-server";
import { runCli } from "./support/run-cli";

const campaignId = "camp_7q2xk9mvt4znw8rh";
const runId = "crun_7q2xk9mvt4znw8rh";
const content = { channel: "whatsapp", whatsapp: { template: "restock" } };
const audience = { topicId: "tpc_7q2xk9mvt4znw8rh", includeTags: ["customers"] };

/** A response body exactly as the API encodes it: decoding first proves the fixture is on contract. */
const onContract = <T, E>(schema: Schema.Codec<T, E>, body: unknown): E =>
  Schema.encodeSync(schema)(Schema.decodeUnknownSync(schema)(body));

const campaign = onContract(CampaignResponse, {
  id: campaignId,
  name: "Restock",
  channel: "whatsapp",
  content,
  audience,
  policy: {},
  definition: { state: "editable", frozenAt: null },
  latestRun: null,
  createdBy: "user_1",
  createdAt: "2026-12-15T00:00:00.000Z",
  updatedAt: "2026-12-15T00:00:00.000Z",
});

const scheduledRun = onContract(CampaignRunResponse, {
  id: runId,
  campaignId,
  status: "scheduled",
  scheduledFor: "2026-12-20T09:00:00.000Z",
  idempotencyKey: null,
  startedAt: null,
  completedAt: null,
  contentSnapshot: content,
  audienceSnapshot: audience,
  policySnapshot: {},
  totalRecipients: 120,
  dispatchedCount: 0,
  failedCount: 0,
  skippedCount: 0,
  pendingCount: 120,
  skippedReasons: [],
  estimatedCompletionAt: "2026-12-20T09:05:00.000Z",
  failureReason: null,
  holdReason: null,
  holdDomainId: null,
  holdUntil: null,
  pilotContinuedAt: null,
  capacityWarning: null,
  lastContactId: null,
  createdBy: "user_1",
  createdAt: "2026-12-15T00:00:00.000Z",
  updatedAt: "2026-12-15T00:00:00.000Z",
});

const heldRun = onContract(CampaignRunResponse, {
  ...scheduledRun,
  status: "paused",
  dispatchedCount: 80,
  skippedCount: 4,
  pendingCount: 36,
  skippedReasons: [
    { reason: "opted_out", count: 3 },
    { reason: "unreachable", count: 1 },
  ],
  holdReason: "whatsapp_messaging_limit",
  holdUntil: "2026-12-21T09:00:00.000Z",
  capacityWarning: "The audience is larger than one messaging-limit window.",
});

const requests: Array<{ method: string; path: string; body: unknown }> = [];
let runReply: unknown = scheduledRun;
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
  response.writeHead(201, { "content-type": "application/json" });
  response.end(JSON.stringify(request.url!.endsWith("/runs") ? runReply : campaign));
});
beforeAll(async () => {
  configHome = await mkdtemp(join(tmpdir(), "samva-whatsapp-broadcasts-"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.close();
  await rm(configHome, { recursive: true, force: true });
});
beforeEach(() => {
  requests.length = 0;
  runReply = scheduledRun;
});

const cli = (args: ReadonlyArray<string>) =>
  runCli(["whatsapp", "broadcasts", ...args], {
    configHome,
    env: { SAMVA_API_URL: apiUrl, SAMVA_API_KEY: "sk_test_whatsapp_broadcasts" },
  });
const create = [
  "create",
  "--topic-id",
  "tpc_7q2xk9mvt4znw8rh",
  "--name",
  "Restock",
  "--template",
  "restock",
  "--include-tags",
  "customers",
];

/** The `--json` envelope byte for byte, so the printed field order is pinned too. */
const envelope = (command: string, data: unknown) =>
  `${JSON.stringify({ schemaVersion: 1, type: "result", command, data }, null, 2)}\n`;

/** The printed run projection, in its printed order. */
const printedRun = (run: Record<string, unknown>) => ({
  id: run["id"],
  campaignId: run["campaignId"],
  status: run["status"],
  scheduledFor: run["scheduledFor"],
  totalRecipients: run["totalRecipients"],
  dispatchedCount: run["dispatchedCount"],
  failedCount: run["failedCount"],
  skippedCount: run["skippedCount"],
  skippedReasons: run["skippedReasons"],
  pendingCount: run["pendingCount"],
  estimatedCompletionAt: run["estimatedCompletionAt"],
  holdReason: run["holdReason"],
  holdUntil: run["holdUntil"],
  capacityWarning: run["capacityWarning"],
});

describe("samva whatsapp broadcasts against API-shaped responses", () => {
  it("prints the created campaign's id, name, and channel and ignores the rest", async () => {
    const json = await cli([...create, "--json"]);
    expect(json.code, json.stderr).toBe(0);
    expect(json.stdout).toBe(
      envelope("whatsapp.broadcasts.create", {
        id: campaignId,
        name: "Restock",
        channel: "whatsapp",
      }),
    );

    const human = await cli(create);
    expect(human.code, human.stderr).toBe(0);
    expect(human.stdout).toBe(
      ["ID       camp_7q2xk9mvt4znw8rh", "Name     Restock", "Channel  whatsapp", ""].join("\n"),
    );
  });

  it.each([true, false])(
    "preserves the created ID after an unreadable run response (JSON %s)",
    async (json) => {
      runReply = {};
      const result = await cli([
        ...create,
        "--run",
        "--idempotency-key",
        "restock-1",
        ...(json ? ["--json"] : []),
      ]);
      expect(result.code).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain(`samva campaigns runs list ${campaignId}`);
      if (json)
        expect(JSON.parse(result.stderr)).toMatchObject({
          type: "error",
          details: { campaignId },
        });
      expect(requests.map(({ path }) => path)).toEqual([
        "/v1/campaigns",
        `/v1/campaigns/${campaignId}/runs`,
      ]);
    },
  );

  it("creates and schedules a run at --at", async () => {
    const result = await cli([...create, "--run", "--at", "2026-12-20T09:00:00Z", "--json"]);
    expect(result.code, result.stderr).toBe(0);
    expect(requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "POST /v1/campaigns",
      `POST /v1/campaigns/${campaignId}/runs`,
    ]);
    expect(requests[1]!.body).toEqual({ scheduledFor: "2026-12-20T09:00:00Z" });
    expect(result.stdout).toBe(
      envelope("whatsapp.broadcasts.create", {
        campaign: { id: campaignId, name: "Restock", channel: "whatsapp" },
        run: printedRun(scheduledRun),
      }),
    );
  });

  it("prints a run held by the messaging limit, its skips, and the capacity warning", async () => {
    runReply = heldRun;
    const human = await cli(["run", campaignId]);
    expect(human.code, human.stderr).toBe(0);
    expect(human.stdout).toBe(
      [
        "Run ID             crun_7q2xk9mvt4znw8rh",
        "Campaign           camp_7q2xk9mvt4znw8rh",
        "Status             paused",
        "Scheduled for      2026-12-20T09:00:00.000Z",
        "Recipients         120",
        "Dispatched         80",
        "Failed             0",
        "Skipped            4",
        "Skipped by reason  opted_out 3, unreachable 1",
        "Held               whatsapp_messaging_limit (the messaging limit its business portfolio shares across numbers; the run resumes on its own, sooner if Meta raises the limit)",
        "Resumes by         2026-12-21T09:00:00.000Z",
        "Pending            36",
        "Est. completion    2026-12-20T09:05:00.000Z",
        "",
      ].join("\n"),
    );
    expect(human.stderr).toBe("Warning: The audience is larger than one messaging-limit window.\n");

    const json = await cli(["run", campaignId, "--json"]);
    expect(json.code, json.stderr).toBe(0);
    expect(json.stdout).toBe(envelope("whatsapp.broadcasts.run", printedRun(heldRun)));
  });

  it("prints a status and skip reason this CLI does not know yet, as the API sent them", async () => {
    // Off contract on purpose: a newer API may add values, and an installed CLI must still print them.
    const newer = {
      ...heldRun,
      status: "throttled_by_partner",
      skippedReasons: [{ reason: "carrier_rejected", count: 4 }],
    };
    runReply = newer;
    const json = await cli(["run", campaignId, "--json"]);
    expect(json.code, json.stderr).toBe(0);
    expect(json.stdout).toBe(envelope("whatsapp.broadcasts.run", printedRun(newer)));

    const human = await cli(["run", campaignId]);
    expect(human.code, human.stderr).toBe(0);
    expect(human.stdout).toContain("Status             throttled_by_partner\n");
    expect(human.stdout).toContain("Skipped by reason  carrier_rejected 4\n");
  });

  it("refuses a run missing a printed field", async () => {
    const { status: _status, ...withoutStatus } = scheduledRun;
    runReply = withoutStatus;
    const result = await cli(["run", campaignId, "--json"]);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(JSON.parse(result.stderr)).toMatchObject({
      type: "error",
      message: "The API answered with an unreadable run.",
    });
  });
});
