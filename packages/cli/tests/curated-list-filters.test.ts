import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "@effect/vitest";

import { createTestServer } from "./support/http-server";
import { runCli } from "./support/run-cli";

const namespaceId = "ns_1234567890123456";
const contactId = "contact_1234567890123456";
const mailboxId = "mbx_1234567890123456";
const projectId = "tproj_1234567890123456";
const after = "2026-11-01T00:00:00.000Z";
const before = "2026-12-01T00:00:00.000Z";
const requests: Array<{ method: string; path: string }> = [];
let configHome = "";
let apiUrl = "";
const server = createTestServer(async (request, response) => {
  // The list filters travel in the query string; these are GET requests.
  request.resume();
  requests.push({ method: request.method!, path: request.url! });
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify({ items: [], nextCursor: null }));
});
beforeAll(async () => {
  configHome = await mkdtemp(join(tmpdir(), "samva-curated-list-filters-"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.close();
  await rm(configHome, { recursive: true, force: true });
});
beforeEach(() => {
  requests.length = 0;
});

const run = (args: ReadonlyArray<string>) =>
  runCli(args, {
    configHome,
    env: { SAMVA_API_URL: apiUrl, SAMVA_API_KEY: "sk_test_curated_list_filters" },
  });

const queryOf = (path: string) => new URL(path, apiUrl).searchParams;

describe("curated list filters reach the contract query", () => {
  it("forwards the namespace filter on messages", async () => {
    const result = await run(["messages", "list", "--namespace", namespaceId, "--json"]);
    expect(result.code, result.stderr).toBe(0);
    expect(queryOf(requests[0]!.path).get("namespaceId")).toBe(namespaceId);
  });

  it("forwards conversation filters", async () => {
    const result = await run([
      "conversations",
      "list",
      "--status",
      "active",
      "--channel",
      "whatsapp",
      "--contact-id",
      contactId,
      "--mailbox-id",
      mailboxId,
      "--after",
      after,
      "--before",
      before,
      "--json",
    ]);
    expect(result.code, result.stderr).toBe(0);
    const query = queryOf(requests[0]!.path);
    expect(query.get("status")).toBe("active");
    expect(query.get("channel")).toBe("whatsapp");
    expect(query.get("contactId")).toBe(contactId);
    expect(query.get("mailboxId")).toBe(mailboxId);
    expect(query.get("after")).toBe(after);
    expect(query.get("before")).toBe(before);
  });

  it("forwards template filters", async () => {
    const result = await run([
      "templates",
      "list",
      "--category",
      "marketing",
      "--channel",
      "email",
      "--status",
      "published",
      "--search",
      "receipt",
      "--project-id",
      projectId,
      "--json",
    ]);
    expect(result.code, result.stderr).toBe(0);
    const query = queryOf(requests[0]!.path);
    expect(query.get("category")).toBe("marketing");
    expect(query.get("channel")).toBe("email");
    expect(query.get("status")).toBe("published");
    expect(query.get("search")).toBe("receipt");
    expect(query.get("projectId")).toBe(projectId);
  });

  it("forwards webhook filters", async () => {
    const result = await run([
      "webhooks",
      "list",
      "--search",
      "billing",
      "--status",
      "active",
      "--json",
    ]);
    expect(result.code, result.stderr).toBe(0);
    const query = queryOf(requests[0]!.path);
    expect(query.get("search")).toBe("billing");
    expect(query.get("status")).toBe("active");
  });
});
