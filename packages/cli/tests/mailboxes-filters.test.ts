import { describe, expect, it } from "@effect/vitest";

import { mailboxId, makeMailboxCliFixture, threadId } from "./mailboxes-fixture";

const { run, assertRequest, state } = makeMailboxCliFixture();
const path = "/v1/mailboxes/filters";
const filterId = "mfilter_1234567890123456";
const runId = "mfrun_1234567890123456";
const labelId = "label_1234567890123456";
const instruction = "Label these AWS and skip the inbox";
const rule = {
  name: "AWS alerts",
  mailboxId,
  enabled: true,
  position: 0,
  mode: "live",
  trigger: { arrival: true },
  when: { from: { domain: "amazonaws.com" } },
  then: [{ label: labelId }, { skipInbox: true }],
  source: "sentence",
};
const saved = { ...rule, id: filterId, version: 1 };
const preview = {
  candidateCount: 3,
  matchCount: 2,
  protectedCount: 0,
  exceptedCount: 1,
  sample: [{ threadId, mailboxId, matches: true, protected: false }],
};
const receipt = {
  id: runId,
  filterId,
  filterVersion: 1,
  mailboxId,
  status: "applying",
  scanned: 0,
  matched: 0,
  applied: 0,
  undone: 0,
  createdAt: "2026-12-08T11:00:00.000Z",
  updatedAt: "2026-12-08T11:00:00.000Z",
};
const draft = {
  kind: "draft",
  rule: { ...rule, then: [{ proposedLabel: "AWS" }, { skipInbox: true }] },
  sentence: "When email arrives from amazonaws.com, add the AWS label and skip the inbox.",
  assumptions: ["Use the sender domain from your examples."],
  preview,
};
const secondThread = "thread_2234567890123456";
const draftArgs = ["draft", "--thread", threadId, "--thread", secondThread, instruction];

describe("mailbox filters", () => {
  it("drafts from repeated thread IDs and prints the complete response as JSON", async () => {
    const result = await run(["filters", ...draftArgs, "--json"], draft);
    expect(result.code, result.stderr).toBe(0);
    assertRequest("POST", `${path}/draft`);
    expect(state.requests[0]?.body).toEqual({ threadIds: [threadId, secondThread], instruction });
    expect(JSON.parse(result.stdout)).toEqual(draft);
    expect(result.stderr).toBe("");
  });

  it("shows the sentence, assumptions, candidate count, and proposed label in human mode", async () => {
    const result = await run(["filters", ...draftArgs], draft);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain(draft.sentence);
    expect(result.stdout).toContain(draft.assumptions[0]);
    expect(result.stdout).toMatch(/Preview matches\s+2/);
    expect(result.stdout).toMatch(/Preview candidates\s+3/);
    expect(result.stdout).toMatch(/Preview kept by exception\s+1/);
    expect(result.stdout).toMatch(/Preview sample\s+1 of 1 match/);
    expect(result.stdout).toMatch(/Choose or create labels before saving\s+AWS/);
  });

  it("presents a question without prompting or saving", async () => {
    const question = {
      kind: "question",
      question: "What should happen to the matching email?",
      assumptions: ["Examples share a sender domain."],
    };
    const result = await run(["filters", "draft", "--thread", threadId, "Handle these"], question);
    expect(result.code, result.stderr).toBe(0);
    assertRequest("POST", `${path}/draft`);
    expect(result.stdout).toContain(question.question);
    expect(result.stdout).toContain(question.assumptions[0]);
  });

  it("requires at least one thread before making a request", async () => {
    const result = await run(["filters", "draft", instruction, "--json"], {});
    expect(result.code, result.stderr).toBe(2);
    expect(result.stderr).toContain("--thread");
    expect(state.requests).toEqual([]);
  });

  interface ContractCase {
    readonly verb: string;
    readonly args?: ReadonlyArray<string>;
    readonly method: string;
    readonly suffix?: string;
    readonly body?: unknown;
    readonly status?: number;
    readonly response: unknown;
  }

  const cases: ReadonlyArray<ContractCase> = [
    { verb: "list", method: "GET", response: [saved] },
    {
      verb: "create",
      args: ["--data", JSON.stringify(rule)],
      method: "POST",
      body: rule,
      response: saved,
    },
    {
      verb: "update",
      args: [filterId, "--data", JSON.stringify({ ifVersion: 1, rule })],
      method: "PUT",
      suffix: `/${filterId}`,
      body: { ifVersion: 1, rule },
      response: { ...saved, version: 2 },
    },
    {
      verb: "delete",
      args: [filterId, "--yes"],
      method: "DELETE",
      suffix: `/${filterId}`,
      response: { success: true },
    },
    {
      verb: "reorder",
      args: ["--filter-ids", filterId],
      method: "PUT",
      suffix: "/order",
      body: { filterIds: [filterId] },
      response: [saved],
    },
    {
      verb: "preview",
      args: ["--data", JSON.stringify(rule)],
      method: "POST",
      suffix: "/preview",
      body: rule,
      response: preview,
    },
    {
      verb: "apply",
      args: [filterId, "--yes"],
      method: "POST",
      suffix: `/${filterId}/apply`,
      status: 202,
      response: receipt,
    },
    {
      verb: "run",
      args: [runId],
      method: "GET",
      suffix: `/runs/${runId}`,
      response: { ...receipt, status: "applied", scanned: 3, matched: 2, applied: 2 },
    },
    {
      verb: "undo",
      args: [runId, "--yes"],
      method: "POST",
      suffix: `/runs/${runId}/undo`,
      status: 202,
      response: { ...receipt, status: "undoing" },
    },
  ];

  it.each(cases)(
    "routes filters $verb through its public endpoint",
    async ({ verb, args = [], method, suffix = "", status, body, response }) => {
      const result = await run(["filters", verb, ...args, "--json"], response, status);
      expect(result.code, result.stderr).toBe(0);
      assertRequest(method, `${path}${suffix}`);
      expect(state.requests[0]?.body).toEqual(body);
      expect(JSON.parse(result.stdout)).toEqual(response);
    },
  );

  it.each([
    ["apply", filterId],
    ["undo", runId],
  ])("requires confirmation before %s in machine mode", async (verb, id) => {
    const result = await run(["filters", verb, id, "--json"], {});
    expect(result.code, result.stderr).toBe(2);
    expect(result.stderr).toContain("--yes");
    expect(state.requests).toEqual([]);
  });
});
