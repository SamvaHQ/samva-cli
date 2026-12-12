import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "@effect/vitest";

import { createTestServer } from "./support/http-server";
import { runCli } from "./support/run-cli";

const nsId = "ns_1234567890123456";
const otherNsId = "ns_6543210987654321";
const domainId = "dom_1234567890123456";
const date = "2026-10-17T00:00:00.000Z";
const namespace = {
  id: nsId,
  name: "Acme",
  createdAt: date,
  metadata: { customerId: "cus_123" },
  updatedAt: date,
};

interface Recorded {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}
let apiUrl = "";
let home = "";
const requests: Array<Recorded> = [];
let reply: { status: number; body: unknown } = { status: 200, body: {} };
const server = createTestServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  requests.push({ method: req.method!, path: req.url!, body: raw ? JSON.parse(raw) : undefined });
  res.writeHead(reply.status, { "content-type": "application/json" });
  res.end(JSON.stringify(reply.body));
});
beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "samva-namespaces-"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  apiUrl = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  server.close();
  await rm(home, { recursive: true, force: true });
});
beforeEach(() => {
  requests.length = 0;
});

const run = (args: ReadonlyArray<string>, response: { status: number; body: unknown }) => {
  reply = response;
  return runCli(["namespaces", ...args], {
    configHome: home,
    env: { SAMVA_API_URL: apiUrl, SAMVA_API_KEY: "sk_test_namespaces" },
  });
};

describe("samva namespaces", () => {
  it("lists namespaces in human and JSON output", async () => {
    const page = {
      items: [{ id: nsId, name: "Acme", createdAt: date }],
      nextCursor: null,
    };
    const human = await run(["list"], { status: 200, body: page });
    expect(human.code, human.stderr).toBe(0);
    expect(human.stdout).toContain(nsId);
    expect(human.stdout).toContain("Acme");
    expect(requests[0]).toMatchObject({ method: "GET", path: "/v1/namespaces" });

    const json = await run(["list", "--json"], { status: 200, body: page });
    expect(json.code, json.stderr).toBe(0);
    expect(JSON.parse(json.stdout).data.items[0].id).toBe(nsId);
  });

  it("creates a namespace with metadata labels", async () => {
    const result = await run(["create", "Acme", "--metadata", "customerId=cus_123", "--json"], {
      status: 201,
      body: namespace,
    });
    expect(result.code, result.stderr).toBe(0);
    expect(requests[0]).toMatchObject({
      method: "POST",
      path: "/v1/namespaces",
      body: { name: "Acme", metadata: { customerId: "cus_123" } },
    });
    expect(JSON.parse(result.stdout).data.id).toBe(nsId);
  });

  it("refuses malformed metadata before any request", async () => {
    const result = await run(["create", "Acme", "--metadata", "nokey"], {
      status: 201,
      body: namespace,
    });
    expect(result.code).toBe(2);
    expect(requests).toEqual([]);
  });

  it("deletes a key through update and merges the rest", async () => {
    const result = await run(
      ["update", nsId, "--name", "Acme Inc", "--metadata", "plan=pro", "--unset-metadata", "old"],
      { status: 200, body: namespace },
    );
    expect(result.code, result.stderr).toBe(0);
    expect(requests[0]).toMatchObject({
      method: "PATCH",
      path: `/v1/namespaces/${nsId}`,
      body: { name: "Acme Inc", metadata: { plan: "pro", old: null } },
    });
  });

  it("requires confirmation to delete outside a terminal", async () => {
    const result = await run(["delete", nsId], { status: 200, body: {} });
    expect(result.code).toBe(2);
    expect(requests).toEqual([]);
  });

  it("assigns exactly one resource", async () => {
    const moved = { type: "domain", id: domainId, namespaceId: nsId };
    const result = await run(["assign", nsId, "--domain", domainId, "--json"], {
      status: 200,
      body: moved,
    });
    expect(result.code, result.stderr).toBe(0);
    expect(requests[0]).toMatchObject({
      method: "POST",
      path: `/v1/namespaces/${nsId}/resources`,
      body: { type: "domain", resourceId: domainId },
    });
    expect(JSON.parse(result.stdout).data).toEqual(moved);
  });

  it.each([
    ["no resource flag", ["assign", nsId]],
    [
      "two resource flags",
      ["assign", nsId, "--domain", domainId, "--sender", "snd_1234567890123456"],
    ],
    ["unassign with none", ["unassign", nsId]],
  ])("rejects %s with a usage error", async (_name, args) => {
    const result = await run(args, { status: 200, body: {} });
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("exactly one resource");
    expect(requests).toEqual([]);
  });

  it("returns a resource to organization level", async () => {
    const result = await run(["unassign", nsId, "--domain", domainId], {
      status: 200,
      body: { type: "domain", id: domainId, namespaceId: null },
    });
    expect(result.code, result.stderr).toBe(0);
    expect(requests[0]).toMatchObject({
      method: "DELETE",
      path: `/v1/namespaces/${nsId}/resources/domain/${domainId}`,
    });
    expect(result.stdout).toContain("organization");
  });

  it("reads usage for a window", async () => {
    const usage = {
      namespaceId: nsId,
      periodStart: date,
      periodEnd: "2026-10-18T00:00:00.000Z",
      emailCount: 12,
      smsCount: 0,
      whatsappCount: 0,
      totalMessages: 12,
      callCount: 0,
      voiceMinutes: 0,
    };
    const human = await run(["usage", nsId, "--after", date], { status: 200, body: usage });
    expect(human.code, human.stderr).toBe(0);
    expect(human.stdout).toContain("12");
    expect(new URL(requests[0]!.path, apiUrl).searchParams.get("after")).toBe(date);

    const json = await run(["usage", nsId, "--json"], { status: 200, body: usage });
    expect(JSON.parse(json.stdout).data.emailCount).toBe(12);
  });
});

describe("--namespace on resource commands", () => {
  it("filters domain lists and places a new domain", async () => {
    reply = { status: 200, body: { items: [], nextCursor: null } };
    const list = await runCli(["email", "domains", "list", "--namespace", otherNsId, "--json"], {
      configHome: home,
      env: { SAMVA_API_URL: apiUrl, SAMVA_API_KEY: "sk_test_namespaces" },
    });
    expect(list.code, list.stderr).toBe(0);
    expect(new URL(requests.at(-1)!.path, apiUrl).searchParams.get("namespaceId")).toBe(otherNsId);

    const add = await runCli(
      [
        "email",
        "domains",
        "add",
        "--domain",
        "acme.example",
        "--namespace",
        nsId,
        "--dry-run",
        "--json",
      ],
      { configHome: home, env: { SAMVA_API_URL: apiUrl, SAMVA_API_KEY: "sk_test_namespaces" } },
    );
    expect(add.code, add.stderr).toBe(0);
    expect(JSON.parse(add.stdout).data).toMatchObject({
      domain: "acme.example",
      namespaceId: nsId,
    });
  });

  it("rejects a namespace id that is not one", async () => {
    const result = await runCli(["contacts", "list", "--namespace", "nope"], {
      configHome: home,
      env: { SAMVA_API_URL: apiUrl, SAMVA_API_KEY: "sk_test_namespaces" },
    });
    expect(result.code).toBe(2);
  });
});

describe("namespace channel resources", () => {
  it.each([
    ["whatsapp-number", "whatsappNumber"],
    ["phone-number", "phoneNumber"],
    ["sms-number", "smsNumber"],
  ])("moves --%s in and out", async (flag, type) => {
    const moved = await run(["assign", nsId, `--${flag}`, "number", "--json"], {
      status: 200,
      body: { type, id: "number", namespaceId: nsId },
    });
    expect(moved.code, moved.stderr).toBe(0);
    expect(requests[0]).toMatchObject({ method: "POST", body: { type, resourceId: "number" } });
    const returned = await run(["unassign", nsId, `--${flag}`, "number", "--json"], {
      status: 200,
      body: { type, id: "number", namespaceId: null },
    });
    expect(returned.code, returned.stderr).toBe(0);
    expect(requests[1]).toMatchObject({
      method: "DELETE",
      path: `/v1/namespaces/${nsId}/resources/${type}/number`,
    });
  });
});

describe("namespace resource list filters", () => {
  it.each(["mailboxes", "webhooks", "agents", "api-keys"])(
    "filters %s by --namespace",
    async (command) => {
      reply = { status: 200, body: { items: [], nextCursor: null } };
      const result = await runCli([command, "list", "--namespace", nsId, "--json"], {
        configHome: home,
        env: { SAMVA_API_URL: apiUrl, SAMVA_API_KEY: "sk_test_namespaces" },
      });
      expect(result.code, result.stderr).toBe(0);
      const path = new URL(requests[0]!.path, apiUrl);
      expect(path.pathname).toBe(`/v1/${command}`);
      expect(path.searchParams.get("namespaceId")).toBe(nsId);
    },
  );
});

describe("namespace flag spelling", () => {
  it.each(["topics", "newsletters"])("uses --namespace for %s", async (command) => {
    reply = { status: 200, body: { items: [], nextCursor: null } };
    const options = {
      configHome: home,
      env: { SAMVA_API_URL: apiUrl, SAMVA_API_KEY: "sk_test_namespaces" },
    };
    const accepted = await runCli([command, "list", "--namespace", nsId, "--json"], options);
    expect(accepted.code, accepted.stderr).toBe(0);
    expect(new URL(requests[0]!.path, apiUrl).searchParams.get("namespaceId")).toBe(nsId);
    const rejected = await runCli([command, "list", "--namespace-id", nsId, "--json"], options);
    expect(rejected.code).toBe(2);
    expect(requests).toHaveLength(1);
  });
});

describe("namespace portal links", () => {
  const linkId = "npl_1234567890123456";
  const link = {
    id: linkId,
    organizationId: "org_1234567890123456",
    namespaceId: nsId,
    createdBy: "user_1234567890123456",
    expiresAt: "2026-10-24T00:00:00.000Z",
    revokedAt: null,
    redirectUrl: "https://app.example.com/settings",
    metadata: { customer: "acme" },
    createdAt: date,
  };

  it("creates a link through the SDK and returns its URL once in clean JSON", async () => {
    const url = "https://portal.samva.dev/#token=private-token";
    const result = await run(
      [
        "portal-links",
        "create",
        nsId,
        "--redirect-url",
        link.redirectUrl,
        "--metadata",
        "customer=acme",
        "--expires-in",
        "3600",
        "--json",
      ],
      { status: 201, body: { ...link, url } },
    );
    expect(result.code, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout).data).toMatchObject({ id: linkId, url });
    expect(requests).toEqual([
      {
        method: "POST",
        path: `/v1/namespaces/${nsId}/portal-links`,
        body: { redirectUrl: link.redirectUrl, metadata: { customer: "acme" }, expiresIn: 3600 },
      },
    ]);
  });

  it("lists a bounded page without a secret URL", async () => {
    const result = await run(
      ["portal-links", "list", nsId, "--limit", "5", "--cursor", "next", "--json"],
      {
        status: 200,
        body: { items: [link], nextCursor: null },
      },
    );
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).data.items).toHaveLength(1);
    const path = new URL(requests[0]!.path, apiUrl);
    expect(path.pathname).toBe(`/v1/namespaces/${nsId}/portal-links`);
    expect(path.searchParams.get("limit")).toBe("5");
    expect(path.searchParams.get("cursor")).toBe("next");
    expect(result.stdout).not.toContain("private-token");
  });

  it("previews create and revoke without sending a request", async () => {
    for (const args of [
      ["create", nsId],
      ["revoke", nsId, linkId],
    ]) {
      const result = await run(["portal-links", ...args, "--dry-run", "--json"], {
        status: 200,
        body: {},
      });
      expect(result.code, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout).data.dryRun).toBe(true);
    }
    expect(requests).toEqual([]);
  });

  it("requires confirmation, then revokes with DELETE", async () => {
    const refused = await run(["portal-links", "revoke", nsId, linkId], {
      status: 200,
      body: link,
    });
    expect(refused.code).toBe(2);
    expect(requests).toEqual([]);
    const result = await run(["portal-links", "revoke", nsId, linkId, "--yes", "--json"], {
      status: 200,
      body: { ...link, revokedAt: date },
    });
    expect(result.code, result.stderr).toBe(0);
    expect(requests).toEqual([
      {
        method: "DELETE",
        path: `/v1/namespaces/${nsId}/portal-links/${linkId}`,
        body: undefined,
      },
    ]);
  });

  it("preserves the API's organization-authority refusal", async () => {
    const result = await run(["portal-links", "create", nsId, "--json"], {
      status: 403,
      body: { _tag: "ForbiddenError", message: "Organization-wide access is required" },
    });
    expect(result.code).toBe(4);
    expect(result.stderr).toContain("ForbiddenError");
  });
});
