import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "@effect/vitest";

import { runCli } from "./support/run-cli";

const projectId = "tproj_2eqcmea000000000";
const project = {
  id: projectId,
  name: "Onboarding",
  namespaceId: null,
  shared: false,
  lifecycle: "active",
  lifecycleVersion: 0,
  lifecycleChangedAt: null,
  templateCount: 1,
  createdAt: "2026-11-06T00:00:00.000Z",
  updatedAt: "2026-11-06T00:00:00.000Z",
};
const archived = {
  ...project,
  lifecycle: "archived",
  lifecycleVersion: 1,
  lifecycleChangedAt: "2027-01-01T12:00:00.000Z",
};
const preview = {
  project,
  blockers: [
    {
      kind: "share_link",
      message: "Delete the project's share link before archiving it.",
      resolvable: true,
    },
  ],
  templates: [
    {
      id: "tmpl_2eqcmea000000000",
      name: "Welcome",
      slug: "welcome",
      channel: "email",
      publicationId: "tpub_2eqcmea000000000",
      publishedAt: "2026-12-01T00:00:00.000Z",
      uses: [
        {
          kind: "topic",
          id: "tpc_2eqcmea000000000",
          name: "News",
          publicationId: null,
          inputContractId: null,
        },
      ],
      moreUses: false,
    },
  ],
  moreTemplates: false,
};

let home = "";
let url = "";
let answer: { readonly status: number; readonly body: unknown } = { status: 200, body: project };
const requests: Array<{ readonly route: string; readonly body: unknown }> = [];
const server = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (chunk: Buffer) => chunks.push(chunk));
  req.on("end", () => {
    const body = Buffer.concat(chunks).toString("utf8");
    requests.push({
      route: `${req.method} ${req.url}`,
      body: body === "" ? undefined : JSON.parse(body),
    });
    res.statusCode = answer.status;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(answer.body));
  });
});

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "samva-template-projects-"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
beforeEach(() => {
  requests.length = 0;
});
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(home, { recursive: true, force: true });
});

const run = (...args: string[]) =>
  runCli(["templates", "projects", ...args], {
    configHome: home,
    env: { SAMVA_API_KEY: "samva_sk_test_projects", SAMVA_API_URL: url },
  });

describe("samva templates projects", () => {
  it("lists archived projects and reads one with its commits", async () => {
    answer = { status: 200, body: { items: [archived], nextCursor: null } };
    const listed = await run("list", "--lifecycle", "archived");
    expect(listed.code).toBe(0);
    expect(listed.stdout).toContain("archived");
    answer = { status: 200, body: project };
    const read = await run("get", projectId, "--json");
    expect(JSON.parse(read.stdout).data).toMatchObject({ id: projectId, lifecycleVersion: 0 });
    answer = { status: 200, body: { projectId, head: "a".repeat(40), commits: [] } };
    expect((await run("history", projectId, "--limit", "5", "--json")).code).toBe(0);
    expect(requests.map(({ route }) => route)).toEqual([
      "GET /v1/templates/projects?lifecycle=archived",
      `GET /v1/templates/projects/${projectId}`,
      `GET /v1/templates/projects/${projectId}/history?limit=5`,
    ]);
  });

  it("previews what keeps sending and what is in the way", async () => {
    answer = { status: 200, body: preview };
    const result = await run("archive-preview", projectId);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      "Welcome (welcome): keeps sending tpub_2eqcmea000000000, used in 1 place",
    );
    expect(result.stdout).toContain("Delete the project's share link before archiving it.");
    expect(requests).toEqual([
      { route: `GET /v1/templates/projects/${projectId}/archive`, body: undefined },
    ]);
  });

  it("archives at the version the caller read, and prints the command that finishes it", async () => {
    const refused = await run("archive", projectId);
    expect(refused.code).toBe(2);
    const dry = await run("archive", projectId, "--expected-version", "0", "--dry-run", "--json");
    expect(JSON.parse(dry.stdout).data).toEqual({
      dryRun: true,
      action: "templates.projects.archive",
      request: { id: projectId, expectedVersion: 0 },
    });
    expect(requests).toEqual([]);

    answer = {
      status: 200,
      body: {
        project: { ...archived, lifecycle: "archiving" },
        retryAt: "2027-01-01T13:00:00.000Z",
      },
    };
    const waiting = await run("archive", projectId, "--expected-version", "0");
    expect(waiting.code).toBe(0);
    expect(waiting.stdout).toContain("2027-01-01T13:00:00.000Z");
    expect(waiting.stdout).toContain(
      `samva templates projects archive ${projectId} --expected-version 0`,
    );
    answer = { status: 200, body: { ...archived, lifecycle: "active", lifecycleVersion: 2 } };
    expect((await run("restore", projectId, "--expected-version", "1", "--json")).code).toBe(0);
    expect(requests).toEqual([
      {
        route: `POST /v1/templates/projects/${projectId}/archive`,
        body: { expectedVersion: 0 },
      },
      {
        route: `POST /v1/templates/projects/${projectId}/restore`,
        body: { expectedVersion: 1 },
      },
    ]);
  });

  it.each([
    ["archive_deferred", "archive-preview"],
    ["lifecycle_changed", "projects get"],
    ["project_archived", "projects restore"],
  ])("names the next command when the API answers %s", async (code, next) => {
    answer = {
      status: 409,
      body: {
        _tag: "ConflictError",
        message: "Not now",
        resource: "TemplateProject",
        code,
      },
    };
    const result = await run("archive", projectId, "--expected-version", "0", "--json");
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stderr).next).toContain(next);
  });
});
