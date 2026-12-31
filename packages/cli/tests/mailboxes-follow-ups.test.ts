import { describe, expect, it } from "@effect/vitest";

import {
  date,
  mailboxId,
  makeMailboxCliFixture,
  message,
  messageId,
  receipt,
  threadId,
} from "./mailboxes-fixture";

const { run, assertRequest, state } = makeMailboxCliFixture();
const followUpId = "mfup_1234567890123456";
const path = "/v1/mailboxes/follow-ups";
const due = { local: "2027-01-08T09:00", timeZone: "Europe/London" };
const followUp = {
  id: followUpId,
  mailboxId,
  source: { outboxId: null, actionId: null, messageId, threadId },
  condition: { type: "reply", from: ["ana@example.com"], match: "any" },
  due: { at: "2027-01-08T09:00:00.000Z", ...due },
  status: "needsAttention",
  reason: "overdue",
  revision: 2,
  latestEvidence: {
    code: "deadlinePassed",
    messageId: null,
    threadId,
    from: null,
    occurredAt: date,
  },
  coverage: { from: date, through: date, gap: null },
  createdAt: date,
  updatedAt: date,
};
const detail = { ...followUp, history: [followUp.latestEvidence], alerts: "noDevice" };
const waiting = {
  followUps: { items: [followUp], hasMore: false, awaitingSend: 1 },
  items: [],
  nextCursor: null,
  coverage: {
    mailboxes: [{ id: mailboxId, address: "support@example.com", kind: "shared" }],
    mailboxCount: 1,
    unreadable: [],
    threadsChecked: 4,
    oldestActivityAt: date,
    newestActivityAt: date,
    unclear: 1,
    assessments: { current: 0, stale: 0, missing: 4 },
  },
};
const sendArgs = ["send", mailboxId, "--to", "ana@example.com", "--subject", "Hi", "--text", "Hi"];
const followUpArgs = [
  "--follow-up-due",
  due.local,
  "--follow-up-time-zone",
  due.timeZone,
  "--follow-up-from",
  "ana@example.com",
];

describe("mailbox follow-ups", () => {
  const cases = [
    {
      args: ["follow-ups", "list", "--status", "waiting", "--thread-id", threadId],
      response: { items: [followUp], nextCursor: null },
      method: "GET",
      url: `${path}?threadId=${threadId}&status=waiting`,
    },
    {
      args: ["follow-ups", "get", followUpId],
      response: detail,
      method: "GET",
      url: `${path}/${followUpId}`,
    },
    {
      args: [
        "follow-ups",
        "create",
        mailboxId,
        messageId,
        "--due",
        due.local,
        "--time-zone",
        due.timeZone,
      ],
      response: detail,
      method: "POST",
      url: path,
      body: { mailboxId, messageId, due },
    },
    {
      args: ["follow-ups", "update", followUpId, "--revision", "2", "--state", "stopped"],
      response: detail,
      method: "PATCH",
      url: `${path}/${followUpId}`,
      body: { expectedRevision: 2, state: "stopped" },
    },
    {
      args: ["waiting", "--on", "me"],
      response: waiting,
      method: "GET",
      url: "/v1/mailboxes/waiting?on=me",
    },
  ];
  for (const { args, response, method, url, body } of cases) {
    it(`${args.slice(0, 2).join(" ")} sends its request, shows the deadline, and keeps --json raw`, async () => {
      const human = await run(args, response);
      expect(human.code, human.stderr).toBe(0);
      assertRequest(method, url);
      if (body !== undefined) expect(state.requests[0]?.body).toEqual(body);
      expect(human.stdout).toContain("Reply from ana@example.com: needs attention (overdue)");
      expect(human.stdout).toContain("2027-01-08 09:00 Europe/London (2027-01-08T09:00:00.000Z)");

      const json = await run([...args, "--json"], response);
      expect(json.code, json.stderr).toBe(0);
      expect(JSON.parse(json.stdout)).toEqual(response);
    });
  }

  it("says when no notification will reach the person, and shows the history", async () => {
    const result = await run(["follow-ups", "get", followUpId], detail);
    expect(result.stdout).toContain("noDevice: no notification will reach you");
    expect(result.stdout).toContain(`${date} deadlinePassed`);
  });

  it("keeps follow-ups apart from suggestions and states coverage", async () => {
    const result = await run(["waiting", "--on", "me"], waiting);
    expect(result.stdout).toContain("Follow-ups you set:");
    expect(result.stdout).toContain("1 on email not yet confirmed as sent");
    expect(result.stdout).toContain("Suggested from your email (not promises or deadlines):");
    expect(result.stdout).toContain("4 conversations on this page, 1 mailboxes");
  });

  it("does not call an empty page with more to check nothing", async () => {
    const result = await run(["waiting", "--on", "them"], {
      ...waiting,
      followUps: null,
      nextCursor: "eyJhdCI6IjIwMjYtMTAtMDZUMDA6MDA6MDAuMDAwMDAwWiIsImlkIjoiYSJ9",
    });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("None on this page; more conversations remain.");
    expect(result.stdout).not.toContain("Follow-ups you set:");
  });

  it("previews a change without calling the API", async () => {
    const result = await run(
      [
        "follow-ups",
        "update",
        followUpId,
        "--revision",
        "2",
        "--due",
        due.local,
        "--time-zone",
        due.timeZone,
        "--dry-run",
        "--json",
      ],
      {},
    );
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      dryRun: true,
      method: "PATCH",
      payload: { expectedRevision: 2, due },
    });
    expect(state.requests).toEqual([]);
  });

  for (const [name, args] of [
    ["waiting without a side", ["waiting"]],
    [
      "an offset in the deadline",
      [
        "follow-ups",
        "create",
        mailboxId,
        messageId,
        "--due",
        "2027-01-08T09:00Z",
        "--time-zone",
        "Europe/London",
      ],
    ],
    [
      "an unknown time zone",
      [
        "follow-ups",
        "create",
        mailboxId,
        messageId,
        "--due",
        due.local,
        "--time-zone",
        "Nowhere/City",
      ],
    ],
    [
      "a deadline without its zone",
      ["follow-ups", "update", followUpId, "--revision", "1", "--due", due.local],
    ],
    [
      "a match without whose reply",
      ["follow-ups", "update", followUpId, "--revision", "1", "--match", "all"],
    ],
    ["an update that changes nothing", ["follow-ups", "update", followUpId, "--revision", "1"]],
    ["a send follow-up without its zone", [...sendArgs, "--follow-up-due", due.local]],
    ["a send follow-up with only a sender", [...sendArgs, "--follow-up-from", "ana@example.com"]],
    ["a follow-up on a draft", [...sendArgs, ...followUpArgs, "--draft"]],
    [
      "a follow-up on a WhatsApp send",
      [
        "send",
        mailboxId,
        "--channel",
        "whatsapp",
        "--to",
        "+14155550123",
        "--text",
        "Hi",
        ...followUpArgs,
      ],
    ],
    [
      "a follow-up on a WhatsApp reply",
      ["reply", mailboxId, messageId, "--template", "tmpl_1234567890123456", ...followUpArgs],
    ],
  ] as const) {
    it(`refuses ${name} as a usage error before any request`, async () => {
      const result = await run([...args, "--json"], {});
      expect(result.code, result.stderr).toBe(2);
      expect(state.requests).toEqual([]);
    });
  }

  it("asks for a follow-up with a send, and leaves a plain send's body unchanged", async () => {
    const accepted = receipt("accepted");
    const followed = await run([...sendArgs, ...followUpArgs], accepted, 202);
    expect(followed.code, followed.stderr).toBe(0);
    expect(state.requests[0]?.body).toEqual({
      to: ["ana@example.com"],
      subject: "Hi",
      text: "Hi",
      personalFollowUp: { due, condition: { type: "reply", from: ["ana@example.com"] } },
    });
    expect(followed.stdout).toContain("Follow-up saved with this send");

    const json = await run([...sendArgs, ...followUpArgs, "--json"], accepted, 202);
    expect(JSON.parse(json.stdout)).toEqual(accepted);

    const plain = await run(sendArgs, accepted, 202);
    expect(state.requests[0]?.body).toEqual({ to: ["ana@example.com"], subject: "Hi", text: "Hi" });
    expect(plain.stdout).not.toContain("Follow-up");
  });

  it("asks for a follow-up with a reply", async () => {
    const result = await run(
      ["reply", mailboxId, messageId, "--html", "<p>Hi</p>", ...followUpArgs.slice(0, 4)],
      receipt("accepted"),
      202,
    );
    expect(result.code, result.stderr).toBe(0);
    assertRequest("POST", `/v1/mailboxes/${mailboxId}/messages/${message.id}/reply`);
    expect(state.requests[0]?.body).toEqual({ html: "<p>Hi</p>", personalFollowUp: { due } });
  });

  const decision = {
    ...detail,
    source: { outboxId: null, actionId: null, messageId: null, threadId: null },
    condition: {
      type: "decision",
      from: ["example.com"],
      question: "Is appeal 521 upheld?",
      references: ["Appeal 521"],
    },
    reason: "decisionDeclined",
    latestEvidence: { ...followUp.latestEvidence, code: "decision", from: "appeals@example.com" },
  };
  const caseArgs = ["--question", "Is appeal 521 upheld?", "--from", "example.com"];

  it("follows a named case and shows where its decision arrived", async () => {
    const result = await run(
      [
        "follow-ups",
        "create-decision",
        mailboxId,
        ...caseArgs,
        "--reference",
        "Appeal 521",
        "--due",
        due.local,
        "--remind",
        "2027-01-06T09:00",
        "--time-zone",
        due.timeZone,
      ],
      decision,
    );
    expect(result.code, result.stderr).toBe(0);
    assertRequest("POST", path);
    expect(state.requests[0]?.body).toEqual({
      mailboxId,
      condition: {
        type: "decision",
        question: "Is appeal 521 upheld?",
        from: ["example.com"],
        references: ["Appeal 521"],
        remind: { local: "2027-01-06T09:00", timeZone: due.timeZone },
      },
      due,
    });
    expect(result.stdout).toContain(
      "Decision from example.com: needs attention (decisionDeclined)",
    );
    expect(result.stdout).toContain("Appeal 521");
    expect(result.stdout).toContain(threadId);
  });

  it("shows which way a stopped case was decided", async () => {
    const decided = { ...decision.latestEvidence, outcome: "approved" };
    const result = await run(["follow-ups", "get", followUpId], {
      ...decision,
      status: "closed",
      reason: "stopped",
      latestEvidence: decided,
      history: [decided, { ...decided, code: "stopped", outcome: undefined, from: null }],
    });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("(stopped)");
    expect(result.stdout).toContain("decision (approved) from appeals@example.com");
  });

  it("replaces the case being followed", async () => {
    const args = ["follow-ups", "update", followUpId, "--revision", "2", ...caseArgs];
    const result = await run([...args, "--reference", "APL-521"], decision);
    expect(result.code, result.stderr).toBe(0);
    expect(state.requests[0]?.body).toEqual({
      expectedRevision: 2,
      condition: {
        type: "decision",
        question: "Is appeal 521 upheld?",
        from: ["example.com"],
        references: ["APL-521"],
      },
    });
  });

  it.each([
    { args: ["--reference", "Appeal 521"], code: "follow_up_case_needs_question" },
    { args: [...caseArgs, "--match", "any"], code: "follow_up_match_reply_only" },
    { args: [...caseArgs, "--reference", "52"], code: "follow_up_case_invalid" },
  ])("refuses $code before calling the API", async ({ args, code }) => {
    const result = await run(
      ["follow-ups", "update", followUpId, "--revision", "2", ...args, "--json"],
      decision,
    );
    expect(result.code).not.toBe(0);
    expect(result.stdout + result.stderr).toContain(code);
    expect(state.requests).toEqual([]);
  });
});
