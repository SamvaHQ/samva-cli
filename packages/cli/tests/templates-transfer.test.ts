import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "@effect/vitest";

import { runCli } from "./support/run-cli";

const templateId = "tmpl_2eqcmea000000000";
const transferId = "ttrf_2eqcmea000000000";
const source = {
  projectId: "tproj_2eqcmea000000000",
  projectName: "Icon ready",
  entryPath: "templates/icon-ready/email.html",
};
const target = { ...source, projectId: "tproj_2eqcmea000000001", projectName: "Icon emails" };
const live = {
  publicationId: "tpub_2eqcmea000000000",
  version: 2,
  publishedAt: "2026-12-01T00:00:00.000Z",
  matchesSaved: true,
};
const preview = {
  templateId,
  templateName: "Icon ready",
  source,
  target,
  live,
  files: [
    {
      path: source.entryPath,
      targetPath: source.entryPath,
      target: "added",
      source: "removed",
    },
    {
      path: "components/sign-off.html",
      targetPath: "components/sign-off.html",
      target: "same",
      source: "removed",
    },
  ],
  examples: [{ name: "standard", matches: true }],
  otherTemplates: { source: 0, target: 9 },
  sourceEmpty: true,
  blockers: [],
  diagnostics: [],
  previewToken: "token-1",
  expiresAt: "2027-01-01T12:30:00.000Z",
};
const transfer = {
  id: transferId,
  templateId,
  source,
  target,
  state: "complete",
  problem: null,
  targetCommitSha: "a".repeat(40),
  cleanupCommitSha: "b".repeat(40),
  removedPaths: [source.entryPath],
  keptFiles: [{ path: "theme.css", reason: "changed" }],
  sourceEmpty: true,
  createdAt: "2027-01-01T12:00:00.000Z",
  movedAt: "2027-01-01T12:00:05.000Z",
  finishedAt: "2027-01-01T12:00:09.000Z",
};
const conflict = (code: string) => ({
  status: 409,
  body: { _tag: "ConflictError", message: "Not now", resource: "Template", code },
});

let home = "";
let url = "";
let answer: { readonly status: number; readonly body: unknown } | "hang up" = {
  status: 200,
  body: preview,
};
const requests: Array<{
  readonly route: string;
  readonly body: unknown;
  readonly key: string | undefined;
}> = [];
const server = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (chunk: Buffer) => chunks.push(chunk));
  req.on("end", () => {
    const body = Buffer.concat(chunks).toString("utf8");
    requests.push({
      route: `${req.method} ${req.url}`,
      body: body === "" ? undefined : JSON.parse(body),
      key: req.headers["idempotency-key"]?.toString(),
    });
    if (answer === "hang up") return void req.socket.destroy();
    res.statusCode = answer.status;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(answer.body));
  });
});

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "samva-template-transfer-"));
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
  runCli(["templates", "transfer", ...args], {
    configHome: home,
    env: { SAMVA_API_KEY: "samva_sk_test_transfer", SAMVA_API_URL: url },
  });
const begin = [
  "start",
  templateId,
  "--to",
  target.projectId,
  "--preview-token",
  "token-1",
] as const;

describe("samva templates transfer", () => {
  it("previews the move and prints the command that starts it", async () => {
    answer = { status: 200, body: preview };
    const result = await run("preview", templateId, "--to", target.projectId);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("tpub_2eqcmea000000000, before and after the move");
    expect(result.stdout).toContain("1 of 1");
    expect(result.stdout).toContain(
      "components/sign-off.html: already there, removed from the source",
    );
    expect(result.stdout).toContain(
      `samva templates transfer start ${templateId} --to ${target.projectId} --preview-token token-1`,
    );
    expect(requests).toEqual([
      {
        route: `POST /v1/templates/${templateId}/transfer/preview`,
        body: { targetProjectId: target.projectId },
        key: undefined,
      },
    ]);
  });

  it("names what stops the move and offers no command to start it", async () => {
    answer = {
      status: 200,
      body: {
        ...preview,
        previewToken: null,
        expiresAt: null,
        blockers: [
          {
            kind: "file_differs",
            message: "The destination has a different file here.",
            projectId: target.projectId,
            path: "components/help-note.html",
          },
        ],
      },
    };
    const result = await run("preview", templateId, "--to", target.projectId);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      "The destination has a different file here. (components/help-note.html)",
    );
    expect(result.stdout).not.toContain("transfer start");
  });

  it("moves a template as previewed and offers to archive the empty source", async () => {
    const dry = await run(...begin, "--dry-run", "--json");
    expect(JSON.parse(dry.stdout).data).toEqual({
      dryRun: true,
      action: "templates.transfer.start",
      request: { id: templateId, targetProjectId: target.projectId, previewToken: "token-1" },
    });
    expect(requests).toEqual([]);

    answer = { status: 200, body: transfer };
    const moved = await run(...begin, "--idempotency-key", "move-1");
    expect(moved.code).toBe(0);
    expect(moved.stdout).toContain("Kept theme.css: it was edited after the move started.");
    expect(moved.stdout).toContain(`samva templates projects archive-preview ${source.projectId}`);
    expect(requests).toEqual([
      {
        route: `POST /v1/templates/${templateId}/transfer`,
        body: { targetProjectId: target.projectId, previewToken: "token-1" },
        key: "move-1",
      },
    ]);
  });

  it("prints what an unfinished move waits for and the command that finishes it", async () => {
    answer = {
      status: 200,
      body: {
        ...transfer,
        state: "moved",
        problem: "The source project has unsaved changes.",
        sourceEmpty: null,
        finishedAt: null,
      },
    };
    const waiting = await run("get", templateId);
    expect(waiting.stdout).toContain("The source project has unsaved changes.");
    expect(waiting.stdout).toContain(
      `samva templates transfer resume ${templateId} --transfer-id ${transferId}`,
    );
    answer = { status: 200, body: transfer };
    expect((await run("resume", templateId, "--transfer-id", transferId, "--json")).code).toBe(0);
    expect(requests.map(({ route, body }) => ({ route, body }))).toEqual([
      { route: `GET /v1/templates/${templateId}/transfer`, body: undefined },
      { route: `POST /v1/templates/${templateId}/transfer/resume`, body: { transferId } },
    ]);
  });

  it.each([
    ["the connection closes", "hang up"],
    ["a gateway answers", { status: 502, body: { message: "Bad gateway" } }],
  ] as const)("points at the record of the move when %s", async (_name, lost) => {
    answer = lost;
    const result = await run(...begin, "--json");
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(`samva templates transfer get ${templateId}`);
  });

  it.each([
    ["transfer_changed", "transfer preview"],
    ["transfer_blocked", "transfer preview"],
    ["project_archived", "projects restore"],
  ])("names the next command when the API answers %s", async (code, next) => {
    answer = conflict(code);
    const result = await run(...begin, "--json");
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stderr).next).toContain(next);
  });
});
