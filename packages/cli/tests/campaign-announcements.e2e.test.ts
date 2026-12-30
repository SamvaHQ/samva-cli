import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";

import { createTestServer } from "./support/http-server";
import { runCli } from "./support/run-cli";

const CAMPAIGN = "camp_1234567890abcdef";
const AT = "2026-10-26T00:00:00Z";
const recipients = [
  { reference: "acct_1", email: "ada@example.test" },
  { reference: "acct_2", email: "ben@example.test" },
];
const content = { channel: "email", email: { subject: "Terms", html: "<p>Terms</p>" } };
const campaign = {
  id: CAMPAIGN,
  name: "Terms",
  channel: "email",
  content,
  audience: {
    kind: "service",
    revision: "terms-1",
    namespaceId: null,
    inputs: 2,
    destinations: 2,
    duplicates: 0,
    invalid: 0,
  },
  policy: {},
  definition: { state: "editable", frozenAt: null },
  latestRun: null,
  draftId: null,
  createdBy: null,
  createdAt: AT,
  updatedAt: AT,
};
const inline = ["--subject", "Terms", "--html", "<p>Terms</p>"];
const RUN = "crun_1234567890abcdef";
const heldRun = {
  id: RUN,
  campaignId: CAMPAIGN,
  status: "paused",
  scheduledFor: AT,
  idempotencyKey: null,
  startedAt: AT,
  completedAt: null,
  contentSnapshot: content,
  audienceSnapshot: campaign.audience,
  policySnapshot: { pilotSize: 1 },
  totalRecipients: 2,
  dispatchedCount: 1,
  failedCount: 0,
  skippedCount: 0,
  pendingCount: 1,
  skippedReasons: [],
  estimatedCompletionAt: null,
  failureReason: null,
  holdReason: "pilot_review",
  holdDomainId: null,
  holdUntil: null,
  pilotContinuedAt: null,
  capacityWarning: null,
  lastContactId: null,
  createdBy: null,
  createdAt: AT,
  updatedAt: AT,
};
const recipient = {
  id: "crcpt_1234567890abcdef",
  runId: RUN,
  contactId: null,
  reference: "acct_1",
  contact: null,
  status: "dispatched",
  messageId: "msg_1234567890abcdef",
  failureReason: null,
  skippedReason: null,
  duplicateOf: null,
  delivery: { outcome: "hard_bounce", at: AT },
  contactDetails: "conflict",
  createdAt: AT,
  updatedAt: AT,
};
const recipientPage = {
  items: [
    recipient,
    {
      ...recipient,
      id: "crcpt_abcdef1234567890",
      reference: "acct_2",
      status: "skipped",
      messageId: null,
      skippedReason: "duplicate",
      duplicateOf: "acct_1",
      delivery: null,
      contactDetails: null,
    },
  ],
  nextCursor: null,
};

describe("service announcements", () => {
  let configHome: string;
  let file: string;
  beforeEach(async () => {
    configHome = await mkdtemp(join(tmpdir(), "samva-announcements-"));
    file = join(configHome, "accounts.json");
    await writeFile(file, JSON.stringify(recipients));
  });
  afterEach(async () => {
    await rm(configHome, { recursive: true, force: true });
  });

  const withApi = async (
    use: (
      run: (args: string[]) => ReturnType<typeof runCli>,
      requests: Array<{ path: string; body: unknown }>,
    ) => Promise<void>,
  ) => {
    const requests: Array<{ path: string; body: unknown }> = [];
    const responses = {
      "/estimate-audience": {
        total: 2,
        eligible: 1,
        excluded: [{ reason: "suppressed", count: 1 }],
      },
      "/exclusions": { excluded: 1, alreadySettled: 0, unknown: 1 },
      "/preview": { subject: "Terms", html: "<p>Terms</p>", text: "Terms" },
      "/test-send": { id: "msg_1234567890abcdef" },
      "/recipients": recipientPage,
      [`/runs/${RUN}`]: heldRun,
      "/resume": { success: true, item: { ...heldRun, status: "dispatching", holdReason: null } },
    };
    const server = createTestServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      const path = req.url ?? "/";
      requests.push({ path, body: body ? JSON.parse(body) : null });
      const { pathname } = new URL(path, "http://test");
      const listing = req.method === "GET" && pathname === "/v1/campaigns";
      res.writeHead(req.method === "POST" && pathname === "/v1/campaigns" ? 201 : 200, {
        "content-type": "application/json",
      });
      res.end(
        JSON.stringify(
          listing
            ? { items: [], nextCursor: null }
            : (Object.entries(responses).find(([suffix]) => pathname.endsWith(suffix))?.[1] ??
                campaign),
        ),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("Test API did not bind");
    const env = {
      SAMVA_API_KEY: "samva_sk_test_announcements",
      SAMVA_API_URL: `http://127.0.0.1:${address.port}`,
    };
    try {
      await use((args) => runCli(["campaigns", ...args], { configHome, env }), requests);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };

  const createArgs = () => [
    "create",
    "--name",
    "Terms",
    ...inline,
    "--service-revision",
    "terms-1",
    "--recipients",
    file,
  ];

  it("creates from a recipients file and prints counts, not addresses", () =>
    withApi(async (run, requests) => {
      const dry = await run([...createArgs(), "--dry-run", "--json"]);
      expect(dry.code).toBe(0);
      expect(dry.stdout).not.toContain("@example.test");
      expect(JSON.parse(dry.stdout)).toMatchObject({
        data: { request: { audience: { recipients: 2 } } },
      });
      expect(requests).toEqual([]);

      const created = await run(createArgs());
      expect(created.code).toBe(0);
      expect(created.stdout).not.toContain("@example.test");
      expect(requests).toMatchObject([
        { body: { audience: { kind: "service", revision: "terms-1", recipients } } },
      ]);
      const shown = await run(["get", CAMPAIGN]);
      expect(shown.stdout).toContain("Service announcement");
    }));

  it("estimates, previews and excludes", () =>
    withApi(async (run, requests) => {
      const estimated = await run(["estimate", CAMPAIGN]);
      expect(estimated.stdout).toContain("suppressed");
      await run(["preview", "--service", ...inline]);
      const refused = await run(["exclude", CAMPAIGN, "--references", "acct_1,acct_9", "--json"]);
      expect(refused.code).not.toBe(0);
      const excluded = await run([
        "exclude",
        CAMPAIGN,
        "--references",
        "acct_1,acct_9",
        "--yes",
        "--json",
      ]);
      expect(JSON.parse(excluded.stdout)).toMatchObject({
        data: { excluded: 1, alreadySettled: 0, unknown: 1 },
      });
      expect(requests.map(({ body }) => body)).toMatchObject([
        { audience: { kind: "service", campaignId: CAMPAIGN }, channel: "email" },
        { audience: { kind: "service" }, content },
        { references: ["acct_1", "acct_9"] },
      ]);
    }));

  it("creates with an explicit sender, a pilot and contact details", () =>
    withApi(async (cli, requests) => {
      const detailed = [
        {
          reference: "acct_1",
          email: "ada@example.test",
          name: "Ada Lovelace",
          externalId: "user_1",
          profile: { firstName: "Ada" },
          metadata: { plan: "pro" },
        },
      ];
      await writeFile(file, JSON.stringify(detailed));
      const args = [
        ...createArgs(),
        "--from",
        "legal@acme.test",
        "--from-name",
        "Acme Legal",
        "--pilot-size",
        "1",
      ];
      const dry = await cli([...args, "--dry-run", "--json"]);
      expect(dry.stdout).not.toContain("Lovelace");
      expect(dry.stdout).not.toContain("ada@example.test");
      expect((await cli(args)).code).toBe(0);
      expect(requests).toMatchObject([
        {
          body: {
            content: { from: { email: "legal@acme.test", name: "Acme Legal" } },
            audience: { recipients: detailed },
            policy: { pilotSize: 1 },
          },
        },
      ]);
    }));

  it("lists by revision and namespace", () =>
    withApi(async (cli, requests) => {
      const listed = await cli([
        "list",
        "--revision",
        "terms-1",
        "--namespace",
        "ns_1234567890abcdef",
      ]);
      expect(listed.stdout).toContain("No campaigns matched.");
      const url = new URL(requests[0]?.path ?? "", "http://test");
      expect(url.searchParams.get("revision")).toBe("terms-1");
      expect(url.searchParams.get("namespaceId")).toBe("ns_1234567890abcdef");
    }));

  it("previews and tests a saved campaign by id, and a draft with a sender", () =>
    withApi(async (cli, requests) => {
      expect((await cli(["preview", "--campaign-id", CAMPAIGN])).code).toBe(0);
      expect((await cli(["test", "--campaign-id", CAMPAIGN])).code).toBe(0);
      await cli(["preview", "--service", ...inline, "--from", "legal@acme.test"]);
      expect(requests.map(({ body }) => body)).toEqual([
        { campaignId: CAMPAIGN },
        { campaignId: CAMPAIGN },
        expect.objectContaining({
          content: expect.objectContaining({ from: { email: "legal@acme.test" } }),
        }),
      ]);
    }));

  it("continues a pilot and reports each recipient's delivery", () =>
    withApi(async (cli, requests) => {
      const shown = await cli(["runs", "get", CAMPAIGN, RUN]);
      expect(shown.stdout).toContain(`runs resume ${CAMPAIGN} ${RUN} --continue-pilot`);
      const dry = await cli(["runs", "resume", CAMPAIGN, RUN, "--continue-pilot", "--dry-run"]);
      expect(dry.stdout).toContain("send to everyone left");
      expect((await cli(["runs", "resume", CAMPAIGN, RUN, "--continue-pilot"])).code).toBe(0);
      expect(requests.at(-1)?.path).toContain("/resume?continuePilot=true");
      await cli(["runs", "resume", CAMPAIGN, RUN]);
      expect(requests.at(-1)?.path).not.toContain("continuePilot");

      const listed = await cli(["runs", "recipients", CAMPAIGN, RUN]);
      for (const value of ["hard_bounce", AT, "Duplicate of", "conflict"])
        expect(listed.stdout).toContain(value);
      const raw = await cli(["runs", "recipients", CAMPAIGN, RUN, "--json"]);
      expect(JSON.parse(raw.stdout)).toMatchObject({ data: recipientPage });
    }));

  it.each([
    ["mixed_saved_campaign", ["preview", "--campaign-id", CAMPAIGN, "--service"]],
    ["mixed_saved_campaign", ["test", "--campaign-id", CAMPAIGN, "--subject", "Terms"]],
    [
      "topic_pilot",
      [
        "create",
        "--name",
        "T",
        "--topic-id",
        "tpc_1234567890abcdef",
        "--pilot-size",
        "5",
        ...inline,
      ],
    ],
    ["from_required", ["preview", "--service", "--from-name", "Acme", ...inline]],
    ["pilot-size", ["create", "--name", "T", "--pilot-size", "25001", ...inline]],
  ])("refuses %s: %j", (code, args) =>
    withApi(async (cli, requests) => {
      const result = await cli([...args, "--json"]);
      expect(result.code).toBe(2);
      expect(`${result.stdout}${result.stderr}`).toContain(code);
      expect(requests).toEqual([]);
    }),
  );

  it.each([
    ["service_audience_incomplete", ["--service-revision", "terms-1"]],
    ["mixed_audience", ["--service-revision", "terms-1", "--topic-id", "tpc_1234567890abcdef"]],
    ["audience_required", []],
  ])("refuses an unclear audience: %s", (code, flags) =>
    withApi(async (run, requests) => {
      const recipientFlags = code === "mixed_audience" ? ["--recipients", file] : [];
      const result = await run([
        "create",
        "--name",
        "Terms",
        ...inline,
        ...flags,
        ...recipientFlags,
        "--json",
      ]);
      expect(result.code).toBe(2);
      expect(`${result.stdout}${result.stderr}`).toContain(code);
      expect(requests).toEqual([]);
    }),
  );

  it("refuses a file it cannot read as recipients without repeating it", () =>
    withApi(async (run) => {
      await writeFile(file, JSON.stringify([{ email: "ada@example.test" }]));
      const result = await run([...createArgs(), "--json"]);
      expect(result.code).toBe(2);
      expect(`${result.stdout}${result.stderr}`).toContain("recipients_invalid");
      expect(`${result.stdout}${result.stderr}`).not.toContain("ada@example.test");
    }));
});
