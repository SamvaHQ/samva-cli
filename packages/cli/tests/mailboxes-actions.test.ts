import { describe, expect, it } from "@effect/vitest";

import {
  makeMailboxCliFixture,
  runner,
  mailboxId,
  messageId,
  actionId,
  summary,
  held,
  discarded,
  receipt,
  cursorAt,
} from "./mailboxes-fixture";
import { runCli } from "./support/run-cli";

const { run, assertRequest, state: mailboxState } = makeMailboxCliFixture();

describe("mailbox command HTTP contracts", () => {
  it("lists quarantine with pagination and a held-time range", async () => {
    const response = { items: [held], nextCursor: cursorAt(messageId) };
    const result = await run(
      [
        "spam",
        "list",
        mailboxId,
        "--limit",
        "5",
        "--cursor",
        cursorAt(messageId),
        "--after",
        "2026-10-01T00:00:00.000Z",
        "--json",
      ],
      response,
    );
    expect(result.code, result.stderr).toBe(0);
    assertRequest(
      "GET",
      `/v1/mailboxes/${mailboxId}/spam/held?limit=5&cursor=${cursorAt(messageId)}&after=2026-10-01T00%3A00%3A00.000Z`,
    );
    expect(JSON.parse(result.stdout)).toEqual(response);
  });

  const envelope = (stderr: string) => JSON.parse(stderr);
  it("preserves the encoded accepted receipt when cancellation loses", async () => {
    const accepted = receipt("accepted");
    const result = await run(
      ["actions", "cancel", mailboxId, actionId, "--json"],
      {
        _tag: "MailboxSendConflictError",
        message: "Already accepted",
        resource: "mailbox-action",
        id: actionId,
        receipt: accepted,
      },
      409,
    );
    expect(result.code).toBe(1);
    const error = envelope(result.stderr);
    expect(error).toMatchObject({
      reason: "MailboxSendConflictError",
      status: 409,
      details: { receipt: accepted },
    });
    expect(error.next).toContain("actions get");
    expect(error.next).not.toMatch(/use a new|use another|different key/i);
    assertRequest("POST", `/v1/mailboxes/${mailboxId}/actions/${actionId}/cancel`);
  });
  for (const operation of ["cancel", "retry"]) {
    it(`tells an API key holder ${operation} requires a person without replacement-send advice`, async () => {
      const result = await run(
        ["actions", operation, mailboxId, actionId, "--json"],
        { _tag: "ForbiddenError", message: "A person is required" },
        403,
      );
      expect(result.code).toBe(4);
      assertRequest("POST", `/v1/mailboxes/${mailboxId}/actions/${actionId}/${operation}`);
      expect(envelope(result.stderr).next).toContain("samva login");
      expect(result.stderr).not.toMatch(/new key|different key|fresh key/i);
      expect(result.stdout).toBe("");
    });
  }

  it("discards with OAuth and leaves authorization to the API", async () => {
    const result = await run(
      ["spam", "discard", mailboxId, messageId, "--yes", "--json"],
      discarded,
      200,
      true,
    );
    expect(result.code, result.stderr).toBe(0);
    assertRequest("POST", `/v1/mailboxes/${mailboxId}/spam/held/${messageId}/discard`, true);
    expect(JSON.parse(result.stdout)).toEqual(discarded);
  });
  it("tells an API key that only a person can discard", async () => {
    const result = await run(
      ["spam", "discard", mailboxId, messageId, "--yes", "--json"],
      { _tag: "ForbiddenError", message: "API keys cannot discard" },
      403,
    );
    expect(result.code, result.stderr).toBe(4);
    assertRequest("POST", `/v1/mailboxes/${mailboxId}/spam/held/${messageId}/discard`);
    const error = envelope(result.stderr);
    expect(error).toMatchObject({ reason: "ForbiddenError", status: 403 });
    expect(error.next).toContain("samva login");
    expect(error.next).toContain("cannot discard");
    expect(result.stdout).toBe("");
  });
  it("keeps the generic forbidden guidance outside release", async () => {
    const result = await run(
      ["list", "--json"],
      { _tag: "ForbiddenError", message: "Missing scope" },
      403,
    );
    expect(result.code, result.stderr).toBe(4);
    expect(envelope(result.stderr).next).toContain("not a broader key");
  });
  it("exits 4 on an unauthorized credential", async () => {
    const result = await run(
      ["threads", mailboxId, "--json"],
      { _tag: "UnauthorizedError", message: "Invalid API key" },
      401,
    );
    expect(result.code, result.stderr).toBe(4);
    expect(envelope(result.stderr)).toMatchObject({ reason: "UnauthorizedError", status: 401 });
  });
  it("passes a typed 404 through with the API's guidance", async () => {
    const body = {
      _tag: "ResourceNotFoundError",
      message: "Mailbox not found. List mailboxes with mailboxes.list.",
      resource: "mailbox",
      id: mailboxId,
    };
    const result = await run(["read", mailboxId, messageId, "--json"], body, 404);
    expect(result.code).toBe(1);
    const error = envelope(result.stderr);
    expect(error).toMatchObject({
      reason: "ResourceNotFoundError",
      status: 404,
      message: body.message,
      details: { resource: "mailbox", id: mailboxId },
    });
    expect(error.next).toContain("List the resource");
  });
  it("carries validation fields and the next step", async () => {
    const body = {
      _tag: "ValidationError",
      message: "Invalid mailbox",
      fields: { slug: ["Slug is taken"] },
    };
    const result = await run(
      ["create", "--address", "a@example.com", "--name", "Support", "--slug", "support", "--json"],
      body,
      422,
    );
    expect(result.code).toBe(1);
    expect(envelope(result.stderr)).toMatchObject({
      reason: "ValidationError",
      status: 422,
      details: { fields: { slug: ["Slug is taken"] } },
      next: "Fix the listed fields before retrying.",
    });
  });
  it("reports idempotency conflicts with the generic conflict guidance", async () => {
    const result = await run(
      ["reply", mailboxId, messageId, "--text", "Hi", "--idempotency-key", "conflict", "--json"],
      { _tag: "ConflictError", message: "Different body", resource: "mailbox-send" },
      409,
    );
    expect(result.code).toBe(1);
    expect(envelope(result.stderr)).toMatchObject({
      reason: "ConflictError",
      status: 409,
      message: "Different body",
      details: { resource: "mailbox-send" },
    });
    expect(result.stdout).toBe("");
  });
  const stream = async (args: string[], pages: unknown[]) => {
    mailboxState.requests = [];
    mailboxState.responses = pages.map((body) => ({ status: 200, body }));
    const result = await runCli(["--no-env-file", runner, "mailboxes", ...args, "--jsonl"], {
      executable: "bun",
      configHome: mailboxState.home,
      env: { SAMVA_API_URL: mailboxState.apiUrl, SAMVA_API_KEY: "sk_test_mailbox" },
    });
    return {
      ...result,
      items: result.stdout
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line).data),
    };
  };
  it("streams every mailbox page with --all and a creation window", async () => {
    const result = await stream(
      [
        "list",
        "--all",
        "--limit",
        "1",
        "--after",
        "2026-10-01T00:00:00Z",
        "--before",
        "2026-10-07T00:00:00Z",
      ],
      [
        { items: [summary], nextCursor: cursorAt(mailboxId) },
        { items: [summary], nextCursor: null },
      ],
    );
    expect(result.code, result.stderr).toBe(0);
    expect(result.items).toEqual([summary, summary]);
    expect(mailboxState.requests).toHaveLength(2);
    const first = new URL(mailboxState.requests[0]!.path, mailboxState.apiUrl);
    expect(first.pathname).toBe("/v1/mailboxes");
    expect(Object.fromEntries(first.searchParams)).toEqual({
      limit: "1",
      after: "2026-10-01T00:00:00.000Z",
      before: "2026-10-07T00:00:00.000Z",
    });
    expect(
      new URL(mailboxState.requests[1]!.path, mailboxState.apiUrl).searchParams.get("cursor"),
    ).toBe(cursorAt(mailboxId));
  });
  it("prints the next cursor for humans", async () => {
    const result = await run(["list"], { items: [summary], nextCursor: cursorAt(mailboxId) });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("Support");
    expect(result.stdout).toContain(`Next cursor  ${cursorAt(mailboxId)}`);
  });
  it("rejects an invalid mailbox date before calling the API", async () => {
    const result = await run(["list", "--after", "yesterday-ish"], {});
    expect(result.code).toBe(2);
    expect(mailboxState.requests).toHaveLength(0);
  });
  it("stops --all when the API repeats a cursor", async () => {
    const result = await stream(
      ["list", "--all"],
      [
        { items: [summary], nextCursor: cursorAt(mailboxId) },
        { items: [summary], nextCursor: cursorAt(mailboxId) },
      ],
    );
    expect(result.code).toBe(1);
    expect(result.items).toHaveLength(2);
    expect(result.stderr).toContain("repeated a pagination cursor");
  });
  it("forwards the thread activity window and starred filter", async () => {
    const result = await run(
      [
        "threads",
        mailboxId,
        "--starred",
        "--after",
        "2026-10-01T00:00:00Z",
        "--before",
        "2026-10-07T12:30:00Z",
        "--json",
      ],
      { items: [], nextCursor: null },
    );
    expect(result.code, result.stderr).toBe(0);
    expect(
      Object.fromEntries(new URL(mailboxState.requests[0]!.path, mailboxState.apiUrl).searchParams),
    ).toEqual({
      starred: "true",
      after: "2026-10-01T00:00:00.000Z",
      before: "2026-10-07T12:30:00.000Z",
    });
  });
  it("streams every quarantine page with --all", async () => {
    const result = await stream(
      ["spam", "list", mailboxId, "--all"],
      [
        { items: [held], nextCursor: cursorAt(messageId) },
        { items: [held], nextCursor: null },
      ],
    );
    expect(result.code, result.stderr).toBe(0);
    expect(result.items).toEqual([held, held]);
    expect(mailboxState.requests.map((request) => request.path)).toEqual([
      `/v1/mailboxes/${mailboxId}/spam/held`,
      `/v1/mailboxes/${mailboxId}/spam/held?cursor=${cursorAt(messageId)}`,
    ]);
  });
  it("requires JSONL before unbounded quarantine traversal", async () => {
    const result = await run(["spam", "list", mailboxId, "--all"], {});
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("all_requires_jsonl");
    expect(mailboxState.requests).toHaveLength(0);
  });
});
