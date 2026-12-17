import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "@effect/vitest";

import { derivedOperations } from "../src/lib/derive/tree";
import {
  makeDerivedCliFixture,
  contactGroup,
  deny,
  requestExample,
} from "./derived-commands-fixture";
import { runCli } from "./support/run-cli";

const { state: cliState, invoke } = makeDerivedCliFixture();
describe("derived CLI request contracts", () => {
  it("prints the contact connection name beside its id and retains the summary in JSON", async () => {
    const contactId = "contact_1234567890123456";
    const item = {
      organizationId: "org_1234567890123456",
      integrationId: "intg_1234567890123456",
      contactId,
      contact: { id: contactId, name: "Ada", displayName: "Ada Lovelace", label: "Ada Lovelace" },
      accountId: "intgacct_1234567890123456",
      provider: "google",
      info: {},
      lastUsedAt: "2026-01-01T00:00:00.000Z",
      idleExpiresAt: "2026-02-01T00:00:00.000Z",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    cliState.response = () => ({ status: 200, body: { items: [item] } });

    const args = ["accounts", "list-contact-connections"];
    const human = await invoke(args);
    expect(human.code, human.stderr).toBe(0);
    expect(human.stdout).toContain("Ada Lovelace");
    expect(human.stdout).toContain(contactId);
    const json = await invoke([...args, "--json"]);
    expect(json.code, json.stderr).toBe(0);
    expect(JSON.parse(json.stdout).data).toEqual({ items: [item] });
  });

  it("encodes repeatable choices and streams each page as JSONL", async () => {
    const cursor = Buffer.from(
      JSON.stringify({
        at: "2026-01-01T00:00:00.000000Z",
        id: "anchor",
      }),
    ).toString("base64url");
    cliState.response = () => ({
      status: 200,
      body: {
        items: [{ ...contactGroup, name: `Group ${cliState.requests.length}` }],
        nextCursor: cliState.requests.length === 1 ? cursor : null,
      },
    });
    const result = await invoke([
      "contact-groups",
      "list",
      "--type",
      "static",
      "--type",
      "smart",
      "--no-is-active",
      "--all",
      "--jsonl",
    ]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    expect(
      result.stdout
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line)),
    ).toMatchObject([
      { type: "result", command: "contact-groups.list", data: { name: "Group 1" } },
      { type: "result", command: "contact-groups.list", data: { name: "Group 2" } },
    ]);
    expect(cliState.requests.map(({ query }) => query.getAll("type"))).toEqual([
      ["static", "smart"],
      ["static", "smart"],
    ]);
    expect(cliState.requests.map(({ query }) => query.get("isActive"))).toEqual(["false", "false"]);
    expect(cliState.requests.map(({ query }) => query.get("cursor"))).toEqual([null, cursor]);
  });

  it("suppresses a nonempty derived list in quiet mode", async () => {
    cliState.response = () => ({
      status: 200,
      body: { items: [{ ...contactGroup, name: "Fixture group" }], nextCursor: null },
    });
    const human = await invoke(["contact-groups", "list"]);
    expect(human.code, human.stderr).toBe(0);
    expect(human.stdout).toContain("Fixture group");
    expect(await invoke(["contact-groups", "list", "--quiet"])).toEqual({
      code: 0,
      stdout: "",
      stderr: "",
    });
    expect(cliState.requests).toHaveLength(2);
  });

  it("prints the OAuth continuation URL after the mutation verdict", async () => {
    const authorizationUrl = "https://accounts.example.com/authorize?state=fixture";
    cliState.response = () => ({
      status: 201,
      body: { accountId: "intgacct_1234567890abcdef", authorizationUrl },
    });
    const result = await invoke([
      "accounts",
      "connect",
      "--data",
      JSON.stringify({ provider: "google", returnTo: "/dashboard/acme/integrations" }),
    ]);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("Completed accounts.connect.\n");
    expect(result.stdout).toContain(authorizationUrl);
    expect(cliState.requests).toHaveLength(1);
  });

  it("validates inline JSON, a file, and stdin in dry runs without credentials or requests", async () => {
    const path = join(cliState.configHome, "contact-group.json");
    const data = JSON.stringify({ name: "Test group", type: "static" });
    await writeFile(path, data);
    for (const source of [data, `@${path}`, "-"]) {
      const result = await runCli(
        ["contact-groups", "create", "--data", source, "--dry-run", "--json"],
        {
          configHome: cliState.configHome,
          stdin: source === "-" ? data : undefined,
          env: { SAMVA_API_URL: cliState.apiUrl },
        },
      );
      expect(result.code, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({
        type: "result",
        command: "contact-groups.create",
        data: { dryRun: true, method: "POST", payload: { name: "Test group", type: "static" } },
      });
    }
    const human = await runCli(["contact-groups", "create", "--data", data, "--dry-run"], {
      configHome: cliState.configHome,
      env: { SAMVA_API_URL: cliState.apiUrl },
    });
    expect(human.code, human.stderr).toBe(0);
    expect(human.stdout).toContain("Dry run: POST /v1/contact-groups");
    expect(human.stdout).toContain('"name": "Test group"');
    expect(human.stdout).toContain('"type": "static"');
    expect(cliState.requests).toEqual([]);
  });

  it("previews a GET explicitly marked as having side effects", async () => {
    const result = await invoke(["integration-catalog", "search", "--dry-run", "--json"]);
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      command: "integration-catalog.search",
      data: { dryRun: true, method: "GET" },
    });
    expect(cliState.requests).toEqual([]);
  });

  it("rejects unknown data and refuses destructive execution without --yes before sending", async () => {
    const invalid = await invoke([
      "contact-groups",
      "create",
      "--data",
      '{"name":"Test","type":"static","typo":true}',
      "--json",
    ]);
    expect(invalid.code).toBe(2);
    expect(JSON.parse(invalid.stderr)).toMatchObject({ reason: "invalid_operation_input" });
    const remove = derivedOperations.find(
      ({ operationId }) => operationId === "contactGroups.remove",
    );
    if (remove === undefined) throw new Error("Missing remove operation");
    const declined = await invoke(requestExample(remove).args.filter((arg) => arg !== "--yes"));
    expect(declined.code).toBe(2);
    expect(JSON.parse(declined.stderr)).toMatchObject({ reason: "confirmation_required" });
    expect(cliState.requests).toEqual([]);
  });

  it.each([
    [403, 4],
    [504, 124],
  ])("maps a response status of %i to exit %i", async (status, code) => {
    cliState.response = () => deny(status);
    const result = await invoke(["contact-groups", "list", "--json"]);
    expect(result.code, result.stderr).toBe(code);
    expect(result.stdout).toBe("");
  });
});
