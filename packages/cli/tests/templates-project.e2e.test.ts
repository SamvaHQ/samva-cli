import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { type AddressInfo, type IncomingMessage, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "@effect/vitest";

import { createTestServer } from "./support/http-server";
import { runCli } from "./support/run-cli";

// The project keeps entries under both roots, `templates/` and the older `emails/`.
// Process-level contract for a project with several entries: `add` registers an entry
// against the clone's project, and `publish --all` publishes every active entry at one
// commit through the real client seam against a local Git remote.

const PROJECT_ID = "tproj_2eqcmea000000000";
const WELCOME_ID = "tmpl_2eqcmea000000000";
const RESET_ID = "tmpl_4reset0000000000";
const DIGEST = "c".repeat(64);
const now = "2026-09-25T00:00:00.000Z";

/** The slug still registered under the `.tsx` file it was written in. */
let legacy: string | undefined;

const template = (id: string, slug: string) => ({
  id,
  namespaceId: null,
  shared: false,
  projectId: PROJECT_ID,
  entryPath:
    legacy === slug
      ? `templates/${slug}.tsx`
      : `${slug === "invitation" ? "emails" : "templates"}/${slug}/email.html`,
  mailboxHistory: null,
  projectLifecycle: "active",
  name: slug,
  slug,
  familyId: null,
  channel: "email",
  description: null,
  category: null,
  email: null,
  sms: null,
  whatsapp: null,
  publicationId: null,
  brand: null,
  inputContractId: null,
  inputSchema: null,
  usageCount: 0,
  lastUsedAt: null,
  status: "draft",
  isActive: true,
  publishedAt: null,
  fromDefault: null,
  replyToDefault: null,
  trackingDefault: null,
  createdAt: now,
  updatedAt: now,
});

const view = () => ({
  workspace: {
    projectId: PROJECT_ID,
    organizationId: "org_1234567890abcdefgh",
    ownerEpoch: 0,
    repositoryName: "template-2eqcmea",
    defaultBranch: "main",
    baseCommit: "a".repeat(40),
    remoteHead: "a".repeat(40),
    pendingRemoteHead: null,
    revision: "7",
    overlay: {},
    assetChanges: [],
    conflicts: [],
    provenance: { references: [] },
    mounts: [{ kind: "project", root: "/project", access: "read-write" }],
    libraryManifestDigest: DIGEST,
    createdAt: now,
    updatedAt: now,
    createdBy: { userId: "user_1234567890abcdef", via: "api" },
    updatedBy: { userId: "user_1234567890abcdef", via: "api" },
  },
  files: {},
});

const receipt = (templateId: string, commitSha: string, entryPath: string) => ({
  id: `tpub_${templateId.slice(5)}`,
  organizationId: "org_1234567890abcdefgh",
  projectId: PROJECT_ID,
  templateId,
  inputContractId: "tcon_2eqcmea000000000",
  commitSha,
  treeSha: DIGEST.slice(0, 40),
  entryPath,
  buildIdentity: DIGEST,
  manifest: {
    templateKey: entryPath,
    compiled: { version: 1, digest: DIGEST, bytes: 1024 },
    compiler: "@samva/markup@0.8.0",
    input: { schemaDigest: DIGEST, contractDigest: DIGEST },
    assets: { base: "https://cdn.samva.test", entries: [] },
    source: { commitSha, treeSha: DIGEST.slice(0, 40), entryPath, treeDigest: DIGEST },
  },
  compiled: { key: "publications/x", digest: DIGEST },
  assets: [],
  warnings: [],
  incompatibilities: [],
  status: "published",
  publishedAt: now,
  publishedBy: "user_1234567890abcdef",
  createdAt: now,
});

let server: Server;
let apiUrl = "";
let root = "";
let clone = "";
let head = "";
/** Entries whose publish the fake API refuses, as a build failure would. */
let failing = new Set<string>();
/** A refusal every publish meets, in place of a receipt. */
let refusal: { readonly status: number; readonly body: unknown } | undefined;
let losePublishResponse = false;
let localRepository = false;
let calls: Array<{ readonly route: string; readonly body: Record<string, unknown> }> = [];
let headers: Array<IncomingMessage["headers"]> = [];

const body = (request: IncomingMessage): Promise<string> =>
  new Promise((done) => {
    let text = "";
    request.on("data", (chunk) => (text += String(chunk)));
    request.on("end", () => done(text));
  });

const git = (args: ReadonlyArray<string>, cwd: string) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const write = async (path: string, text: string) => {
  await mkdir(dirname(join(clone, path)), { recursive: true });
  await writeFile(join(clone, path), text);
};

const cli = (args: ReadonlyArray<string>) =>
  runCli(args, {
    configHome: join(root, "config"),
    cwd: clone,
    env: {
      SAMVA_API_KEY: "samva_test_key",
      SAMVA_API_URL: apiUrl,
      ...(localRepository
        ? {
            GIT_CONFIG_COUNT: "1",
            GIT_CONFIG_KEY_0: `url.${join(root, "origin.git")}.insteadOf`,
            GIT_CONFIG_VALUE_0: "https://artifacts.test/samva/template.git",
          }
        : {}),
    },
  });

const email = (title: string) =>
  `<!doctype html>\n<html lang="en"><head><title>${title}</title></head><body><p>${title}</p></body></html>\n`;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "samva-project-"));
  git(["init", "--quiet", "--bare", "--initial-branch=main", "origin.git"], root);
  git(["clone", "--quiet", "origin.git", "work"], root);
  clone = join(root, "work");
  git(["config", "user.email", "cli@samva.test"], clone);
  git(["config", "user.name", "Samva CLI test"], clone);
  await write("templates/welcome/email.html", email("Welcome"));
  await write("templates/welcome/sms.txt", "Welcome");
  await write("templates/reset/email.html", email("Reset"));
  await write("emails/invitation/email.html", email("Invitation"));
  await write("components/site-note.html", "<p><slot></slot></p>\n");
  git(["add", "."], clone);
  git(["commit", "--quiet", "-m", "Account email"], clone);
  git(["push", "--quiet", "origin", "main"], clone);
  git(["config", "--local", "samva.projectId", PROJECT_ID], clone);
  head = git(["rev-parse", "HEAD"], clone);

  server = createTestServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const text = await body(request);
    const payload = text.length > 0 ? (JSON.parse(text) as Record<string, unknown>) : {};
    const route = `${request.method} ${url.pathname}`;
    calls.push({ route, body: payload });
    headers.push(request.headers);
    const send = (status: number, value: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    if (route === "GET /v1/starters/") {
      return send(200, {
        items: [
          {
            id: "welcome",
            channel: "email",
            category: "transactional",
            name: "Welcome",
            description: "Welcome email",
            variables: [],
          },
          {
            id: "digest",
            channel: "email",
            category: "digest",
            name: "Digest",
            description: "Digest email",
            variables: [],
          },
          {
            id: "sms-alert",
            channel: "sms",
            category: "transactional",
            name: "Alert",
            description: "SMS alert",
            variables: [],
          },
        ],
      });
    }
    if (route === "POST /v1/templates") return send(201, template(WELCOME_ID, "welcome"));
    if (route === `GET /v1/templates/${WELCOME_ID}`)
      return send(200, template(WELCOME_ID, "welcome"));
    if (route === "GET /v1/templates" && url.searchParams.get("projectId") === PROJECT_ID) {
      return send(200, {
        items: [template(WELCOME_ID, "welcome"), template(RESET_ID, "reset")],
        nextCursor: null,
      });
    }
    if (route.startsWith("GET /v1/templates/") && url.pathname.endsWith("/repository")) {
      return send(200, {
        remote: "https://artifacts.test/samva/template.git",
        defaultBranch: "main",
      });
    }
    if (route.startsWith("POST /v1/templates/") && url.pathname.endsWith("/workspace")) {
      return send(200, view());
    }
    const published = /^POST \/v1\/templates\/(tmpl_\w+)\/publications$/.exec(route);
    if (published) {
      const entryPath = String(payload["entryPath"]);
      if (losePublishResponse) {
        losePublishResponse = false;
        return response.destroy();
      }
      if (refusal !== undefined) return send(refusal.status, refusal.body);
      if (failing.has(entryPath)) {
        return send(409, {
          _tag: "ConflictError",
          resource: "TemplatePublication",
          message: `Template file ${entryPath} does not exist at commit ${String(payload["commitSha"])}.`,
        });
      }
      return send(201, receipt(published[1]!, String(payload["commitSha"]), entryPath));
    }
    if (route === `PATCH /v1/templates/${RESET_ID}`) {
      const { entryPath } = payload["data"] as { readonly entryPath: string };
      return send(200, { ...template(RESET_ID, "reset"), entryPath });
    }
    if (route === `POST /v1/templates/projects/${PROJECT_ID}/entries`) {
      return send(201, {
        ...template("tmpl_4nv4te0000000000", String(payload["slug"])),
        entryPath: payload["entryPath"],
        name: payload["name"],
        channel: payload["channel"] ?? "email",
      });
    }
    send(404, { _tag: "ResourceNotFoundError", resource: "Route", id: route, message: "no route" });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

beforeEach(() => {
  failing = new Set();
  refusal = undefined;
  legacy = undefined;
  losePublishResponse = false;
  localRepository = false;
  calls = [];
  headers = [];
});

afterAll(async () => {
  await new Promise<void>((done) => server.close(() => done()));
  await rm(root, { recursive: true, force: true });
});

const data = <T>(stdout: string): T => (JSON.parse(stdout) as { readonly data: T }).data;

describe("samva templates publish --all", () => {
  it("publishes every active entry at one commit and names unregistered entries", async () => {
    const result = await cli(["templates", "publish", "--all", "--json"]);

    expect(result.code, result.stderr).toBe(0);
    expect(data(result.stdout)).toStrictEqual({
      action: "templates.publish",
      commitSha: head,
      publications: [
        {
          templateId: RESET_ID,
          slug: "reset",
          entryPath: "templates/reset/email.html",
          ok: true,
          publicationId: `tpub_${RESET_ID.slice(5)}`,
          status: "published",
        },
        {
          templateId: WELCOME_ID,
          slug: "welcome",
          entryPath: "templates/welcome/email.html",
          ok: true,
          publicationId: `tpub_${WELCOME_ID.slice(5)}`,
          status: "published",
        },
      ],
      unregistered: ["emails/invitation/email.html"],
    });
    const publishes = calls.filter(({ route }) => route.endsWith("/publications"));
    const keys = calls.flatMap(({ route }, index) =>
      route.endsWith("/publications") ? [headers[index]?.["idempotency-key"]] : [],
    );
    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keys[1]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keys[1]).not.toBe(keys[0]);
    expect(publishes.map((call) => call.body)).toStrictEqual([
      {
        projectId: PROJECT_ID,
        commitSha: head,
        entryPath: "templates/reset/email.html",
        expectedWorkspaceRevision: "7",
      },
      {
        projectId: PROJECT_ID,
        commitSha: head,
        entryPath: "templates/welcome/email.html",
        expectedWorkspaceRevision: "7",
      },
    ]);
  });

  it("recovers a lost publication response and reports success in JSON", async () => {
    losePublishResponse = true;
    const result = await cli(["templates", "publish", "templates/welcome/email.html", "--json"]);
    expect(result.code, result.stderr).toBe(0);
    expect(data(result.stdout)).toMatchObject({
      publications: [{ ok: true, entryPath: "templates/welcome/email.html" }],
    });
    const keys = calls.flatMap(({ route }, index) =>
      route.endsWith("/publications") ? [headers[index]?.["idempotency-key"]] : [],
    );
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keys).toEqual([keys[0], keys[0]]);
  });

  it("reports each entry and exits non-zero when one entry fails", async () => {
    failing = new Set(["templates/reset/email.html"]);

    const result = await cli(["templates", "publish", "--all", "--json"]);

    expect(result.code).not.toBe(0);
    const publications = data<{
      publications: ReadonlyArray<{ entryPath: string; ok: boolean }>;
    }>(result.stdout).publications;
    expect(publications.map(({ entryPath, ok }) => [entryPath, ok])).toStrictEqual([
      ["templates/reset/email.html", false],
      ["templates/welcome/email.html", true],
    ]);
  });

  it("requires an entry or --all when the project has several templates", async () => {
    const result = await cli(["templates", "publish"]);

    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("has 2 templates. Pass an entry path or --all.");
    expect(calls.some(({ route }) => route.endsWith("/publications"))).toBe(false);
  });

  it("prints each entry's result to stdout when piped", async () => {
    const result = await cli(["templates", "publish", "templates/welcome/email.html"]);

    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain(`Commit ${head}`);
    expect(result.stdout).toContain(`published     templates/welcome/email.html  welcome  tpub_`);
    expect(result.stderr).toBe("");
  });

  it("publishes one named entry and refuses an unregistered one", async () => {
    const one = await cli(["templates", "publish", "templates/welcome/email.html", "--json"]);
    expect(one.code, one.stderr).toBe(0);
    expect(
      calls.filter(({ route }) => route.endsWith("/publications")).map(({ route }) => route),
    ).toStrictEqual([`POST /v1/templates/${WELCOME_ID}/publications`]);

    const unregistered = await cli(["templates", "publish", "emails/invitation/email.html"]);
    expect(unregistered.code).not.toBe(0);
    expect(unregistered.stderr).toContain("samva templates add emails/invitation/email.html");
  });
});

describe("samva templates publish and TSX", () => {
  const publications = () => calls.filter(({ route }) => route.endsWith("/publications"));

  it("shows the refusal of a project that still defines TSX templates", async () => {
    const message = [
      "templates/old.tsx:1:10 legacy-tsx-template: templates/old.tsx is a TSX template.",
      "  Upgrade: Write email.html.",
      "templates/older.tsx:1:10 legacy-tsx-template: templates/older.tsx is a TSX template.",
      "  Upgrade: Write email.html.",
    ].join("\n");
    refusal = {
      status: 422,
      body: { _tag: "TemplateSourceError", message, diagnostics: [] },
    };

    const result = await cli(["templates", "publish", "templates/welcome/email.html"]);

    expect(result.code).toBe(1);
    expect(result.stdout + result.stderr).toContain("templates/old.tsx is a TSX template.");
    expect(result.stdout + result.stderr).toContain("templates/older.tsx is a TSX template.");
    expect(result.stdout + result.stderr).toContain("Upgrade: Write email.html.");
  });

  it("says to convert a template registered under a TSX file the commit still has", async () => {
    legacy = "reset";
    await write("templates/reset.tsx", "export default 1;\n");
    git(["add", "."], clone);
    git(["commit", "--quiet", "-m", "Keep the TSX"], clone);
    git(["push", "--quiet", "origin", "main"], clone);
    try {
      const result = await cli(["templates", "publish", "templates/reset.tsx"]);

      expect(result.code).toBe(1);
      expect(result.stdout + result.stderr).toContain("templates/reset.tsx is a TSX template");
      expect(publications()).toStrictEqual([]);
    } finally {
      git(["reset", "--quiet", "--hard", head], clone);
      git(["push", "--quiet", "--force", "origin", "main"], clone);
    }
  });

  it("says to point a template at its HTML file when the registered TSX file is gone", async () => {
    legacy = "reset";

    const result = await cli(["templates", "publish", "--all", "--json"]);

    expect(result.code).toBe(1);
    const published = data<{
      publications: ReadonlyArray<{ entryPath: string; ok: boolean; error?: string }>;
    }>(result.stdout).publications;
    expect(published.map(({ entryPath, ok }) => [entryPath, ok])).toStrictEqual([
      ["templates/reset.tsx", false],
      ["templates/welcome/email.html", true],
    ]);
    expect(published[0]?.error).toContain(
      `still registered as templates/reset.tsx, which commit ${head} does not have. Point it at the HTML file that replaced it`,
    );
    expect(published[0]?.error).toContain("samva templates move templates/reset.tsx");
    expect(publications()).toHaveLength(1);
  });

  it("refuses a publish from a stale workspace revision and writes nothing else", async () => {
    refusal = {
      status: 409,
      body: {
        _tag: "ConflictError",
        resource: "TemplateWorkspace",
        message: "Template workspace moved.",
      },
    };

    const result = await cli(["templates", "publish", "templates/welcome/email.html"]);

    expect(result.code).toBe(1);
    expect(result.stdout + result.stderr).toContain("Template workspace moved.");
    expect(publications().map((call) => call.body["expectedWorkspaceRevision"])).toStrictEqual([
      "7",
    ]);
    expect(git(["rev-parse", "HEAD"], clone)).toBe(head);
    expect(git(["status", "--porcelain"], clone)).toBe("");
  });
});

describe("samva templates move", () => {
  it("points a converted template at its HTML and names the pin that keeps its local id", async () => {
    legacy = "reset";

    const result = await cli([
      "templates",
      "move",
      "templates/reset.tsx",
      "templates/reset/email.html",
    ]);

    expect(result.code, result.stderr).toBe(0);
    expect(calls.at(-1)).toStrictEqual({
      route: `PATCH /v1/templates/${RESET_ID}`,
      body: { data: { entryPath: "templates/reset/email.html" } },
    });
    expect(result.stderr).toContain('"templates/reset/email.html": "reset"');

    const machine = await cli([
      "templates",
      "move",
      "templates/reset.tsx",
      "templates/reset/email.html",
      "--json",
    ]);
    expect(machine.code, machine.stderr).toBe(0);
    expect(JSON.parse(machine.stdout).data.warnings).toEqual([
      expect.stringContaining('"templates/reset/email.html": "reset"'),
    ]);
  });

  it("says nothing about the local id of a converted template that pins one", async () => {
    legacy = "reset";
    onTestFinished(() => rm(join(clone, "sml.json")));
    await write(
      "sml.json",
      JSON.stringify({ ids: { "templates/reset/email.html": "password-reset" } }),
    );

    const result = await cli([
      "templates",
      "move",
      "templates/reset.tsx",
      "templates/reset/email.html",
      "--json",
    ]);

    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).data).not.toHaveProperty("warnings");
  });

  it.each(["templates/reset/whatsapp.html", "templates/reset/sms.txt", "templates/reset.tsx"])(
    "refuses to move an email template to %s without writing",
    async (to) => {
      const result = await cli(["templates", "move", RESET_ID, to]);

      expect(result.code).toBe(2);
      expect(calls.filter(({ route }) => route.startsWith("PATCH"))).toStrictEqual([]);
    },
  );
});

describe("samva templates add", () => {
  it("registers an entry against the clone's project", async () => {
    const result = await cli([
      "templates",
      "add",
      "emails/invitation/email.html",
      "--slug",
      "invitation",
      "--name",
      "Invitation",
      "--json",
    ]);

    expect(result.code, result.stderr).toBe(0);
    expect(calls.at(-1)).toStrictEqual({
      route: `POST /v1/templates/projects/${PROJECT_ID}/entries`,
      body: {
        entryPath: "emails/invitation/email.html",
        name: "Invitation",
        slug: "invitation",
        channel: "email",
      },
    });
  });

  it("sends the channel of a WhatsApp entry", async () => {
    await write(
      "templates/receipt/whatsapp.html",
      `<wa-template language="en_US" category="utility"><wa-body>Your order is ready</wa-body></wa-template>`,
    );
    const result = await cli([
      "templates",
      "add",
      "templates/receipt/whatsapp.html",
      "--slug",
      "receipt",
      "--name",
      "Receipt",
      "--json",
    ]);

    expect(result.code, result.stderr).toBe(0);
    expect(data(result.stdout)).toMatchObject({ channel: "whatsapp" });
    expect(calls.at(-1)).toStrictEqual({
      route: `POST /v1/templates/projects/${PROJECT_ID}/entries`,
      body: {
        entryPath: "templates/receipt/whatsapp.html",
        name: "Receipt",
        slug: "receipt",
        channel: "whatsapp",
      },
    });
    await rm(join(clone, "templates/receipt"), { recursive: true });
  });

  it("names a template by its path's id, and by the id sml.json pins", async () => {
    const dryRun = async (path: string) => {
      const result = await cli(["templates", "add", path, "--dry-run", "--json"]);
      expect(result.code, result.stderr).toBe(0);
      return data<{ request: { slug: string; name: string } }>(result.stdout).request;
    };

    // A file not written yet, and a second language of a written one.
    expect(await dryRun("templates/shipped/email.html")).toMatchObject({
      slug: "shipped-email",
      name: "Shipped email",
    });
    expect(await dryRun("templates/welcome/email.hi.html")).toMatchObject({
      slug: "welcome-email-hi",
    });
    await write(
      "sml.json",
      JSON.stringify({ ids: { "templates/welcome/email.html": "account-welcome" } }),
    );
    try {
      expect(await dryRun("templates/welcome/email.html")).toMatchObject({
        slug: "account-welcome",
        name: "Account welcome",
      });
    } finally {
      await rm(join(clone, "sml.json"));
    }
    expect(calls).toStrictEqual([]);
  });

  it("refuses two messages that would share an id", async () => {
    await write(
      "sml.json",
      JSON.stringify({ ids: { "templates/welcome/email.html": "reset-email" } }),
    );
    try {
      const result = await cli(["templates", "add", "templates/welcome/email.html", "--dry-run"]);

      expect(result.code).toBe(1);
      expect(result.stderr).toContain("duplicate-template-id");
      expect(result.stderr).toContain("templates/reset/email.html");
      expect(calls).toStrictEqual([]);
    } finally {
      await rm(join(clone, "sml.json"));
    }
  });

  it.each([
    ["templates/../email.html", "is not a template entry"],
    ["templates/reset.tsx", "is a TSX template"],
    ["templates/welcome/sms.txt", "registers email.html and whatsapp.html"],
  ])("refuses %s before calling the API", async (path, reason) => {
    const result = await cli(["templates", "add", path]);

    expect(result.code).toBe(2);
    expect(result.stderr).toContain(reason);
    expect(calls).toStrictEqual([]);
  });

  it("refuses a path outside templates/ and emails/ before calling the API", async () => {
    const result = await cli([
      "templates",
      "add",
      "src/invitation/email.html",
      "--slug",
      "invitation",
    ]);

    expect(result.code).not.toBe(0);
    expect(calls).toStrictEqual([]);
  });
});

describe("samva templates init --gallery-template", () => {
  it("validates the email starter and sends it in the create request before cloning", async () => {
    localRepository = true;
    const destination = join(root, "starter-clone");
    const result = await cli([
      "templates",
      "init",
      "--name",
      "Welcome",
      "--gallery-template",
      "welcome",
      "--dir",
      destination,
      "--json",
    ]);

    expect(result.code, result.stderr).toBe(0);
    expect(data(result.stdout)).toMatchObject({
      action: "templates.init",
      templateId: WELCOME_ID,
      dir: destination,
      commit: head,
    });
    expect(calls.slice(0, 2).map((call) => call.route)).toEqual([
      "GET /v1/starters/",
      "POST /v1/templates",
    ]);
    expect(calls[1]?.body).toMatchObject({ name: "Welcome", galleryTemplateId: "welcome" });
    expect(headers[0]?.["x-api-key"]).toBe("samva_test_key");
    expect(headers[0]?.["x-samva-client"]).toBe(headers[1]?.["x-samva-client"]);
    expect(headers[0]?.["x-samva-client"]).toMatch(/^cli\//);
  });

  it.each(["missing", "sms-alert"])(
    "refuses %s and lists email starter ids without creating",
    async (starter) => {
      const result = await cli([
        "templates",
        "init",
        "--name",
        "Welcome",
        "--gallery-template",
        starter,
        "--json",
      ]);

      expect(result.code).toBe(2);
      expect(result.stderr).toContain("unknown_starter");
      expect(result.stderr).toContain(`Unknown gallery template '${starter}'`);
      expect(result.stderr).toContain("Valid gallery template ids: welcome, digest.");
      expect(calls.map((call) => call.route)).toEqual(["GET /v1/starters/"]);
    },
  );
});
