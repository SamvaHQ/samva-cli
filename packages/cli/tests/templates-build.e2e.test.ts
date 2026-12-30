import { spawn } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { type AddressInfo, createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "@effect/vitest";
import { DIAGNOSTIC_CODES } from "@samva/markup/diagnostics";
import type { BuildTemplatesResult } from "@samva/vite/build";

// Never called: puts the spawned entry in this file's import graph for `vitest --changed`.
void (() => import("../src/bin.ts"));

const CLI_ROOT = fileURLToPath(new URL("..", import.meta.url));
const BIN = join(CLI_ROOT, "src/bin.ts");
const roots: string[] = [];

const environment = (): NodeJS.ProcessEnv => {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith("SAMVA_")) delete env[key];
  delete env.FORCE_COLOR;
  return { ...env, NO_COLOR: "1" };
};

const run = (root: string, args: readonly string[], env: NodeJS.ProcessEnv = {}, bin = BIN) =>
  new Promise<{ code: number | null; stdout: string; stderr: string }>((done, reject) => {
    const child = spawn("bun", ["run", "--no-env-file", bin, "templates", ...args], {
      cwd: root,
      env: { ...environment(), ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", reject);
    child.on("close", (code) => done({ code, stdout, stderr }));
  });

type Files = Readonly<Record<string, string>>;

const example = (value: unknown) => JSON.stringify(value);

/** A list email: `prepare.js` computes the subject's count and the rows it shows. */
const people = ({
  body = "",
  name = "Ada",
  other = [{ name: "Grace", active: true }] as unknown,
} = {}): Files => ({
  "message/email.html": `<!doctype html>
<html lang="en">
  <head>
    <title>People: {{ view.count }}</title>
    <meta name="preheader" content="Who is active" />
  </head>
  <body>
    ${body}
    <p data-each="person in view.active" data-key="person.name">{{ person.name }}</p>
  </body>
</html>
`,
  "message/prepare.js": `export function prepare(input) {
  return { count: input.people.length, active: input.people.filter((person) => person.active) };
}
`,
  "message/schema.json": JSON.stringify({
    type: "object",
    properties: {
      people: {
        type: "array",
        items: {
          type: "object",
          properties: { name: { type: "string" }, active: { type: "boolean" } },
          required: ["name", "active"],
          additionalProperties: false,
        },
      },
    },
    required: ["people"],
    additionalProperties: false,
  }),
  "message/examples/standard.json": example({
    people: [
      { name, active: true },
      { name: "Grace", active: false },
    ],
  }),
  "message/examples/other.json": example({ people: other }),
});

/** One message family with a file for each channel. */
const alert: Files = {
  "alert/email.html": `<!doctype html>
<html lang="en">
  <head><title>Your code</title></head>
  <body><p>Code {{ code }}</p></body>
</html>
`,
  "alert/sms.txt": "Your code is {{ code }}",
  "alert/whatsapp.html": `<wa-template language="en_US" category="utility">
  <wa-body>Order {{ code }} is ready.</wa-body>
</wa-template>
`,
  "alert/whatsapp.review.json": example({ code: "123456" }),
  "alert/examples/standard.json": example({ code: "123456" }),
};

const tsx = `import { defineTemplate } from "@samva/markup";
export default defineTemplate({ id: "welcome" });
`;

const write = async (root: string, files: Files) => {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
};

/** A project under `dir`; `sml.json` gives the list email the id `people`. */
const project = async (files: Files = people(), dir = "emails") => {
  const root = await mkdtemp(join(CLI_ROOT, ".tmp-executable-build-"));
  roots.push(root);
  await write(
    root,
    Object.fromEntries(Object.entries(files).map(([path, content]) => [`${dir}/${path}`, content])),
  );
  if (files["message/email.html"] !== undefined)
    await write(root, {
      "sml.json": JSON.stringify({ ids: { [`${dir}/message/email.html`]: "people" } }),
    });
  return root;
};

const brandedParagraph = '<p class="text-primary">Brand</p>';

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A stub `/v1/brands` answering with one default brand. */
const startBrandApi = (): Promise<{ url: string; close: () => Promise<void> }> =>
  new Promise((resolve) => {
    const brand = {
      id: "brand_7q2xk9mvt4znw8rh",
      namespaceId: null,
      slug: "acme",
      name: "Acme",
      isDefault: true,
      css: "@theme {\n  --color-primary: #e11d48;\n  --color-primary-foreground: #ffffff;\n}\n",
      assets: {},
      footer: {},
      digest: "acme-digest",
      createdAt: "2026-09-26T00:00:00.000Z",
      updatedAt: "2026-09-26T00:00:00.000Z",
    };
    const server = createServer((req, res) => {
      res.writeHead(req.url === "/v1/brands" ? 200 : 404, { "content-type": "application/json" });
      res.end(JSON.stringify(req.url === "/v1/brands" ? { items: [brand] } : {}));
    });
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((closed) => server.close(() => closed())),
      });
    });
  });

describe("template authoring commands", () => {
  it.each(["--json", "--jsonl"])(
    "pipes a large check result with %s without truncating its JSON envelope",
    async (mode) => {
      const name = "Ada".repeat(100_000);
      const root = await project(people({ name }));
      const checked = await run(root, ["check", mode]);
      expect(checked.code, checked.stderr).toBe(0);
      expect(checked.stderr).toBe("");
      expect(checked.stdout.length).toBeGreaterThan(300_000);
      expect(JSON.parse(checked.stdout)).toMatchObject({
        schemaVersion: 1,
        type: "result",
        command: "templates.check",
        data: { ok: true },
      });
      expect(checked.stdout).toContain(name);
    },
    30_000,
  );

  it("prints the check, build, and render --out results to stdout when piped", async () => {
    const root = await project();
    const checked = await run(root, ["check"]);
    expect(checked.code, checked.stderr).toBe(0);
    expect(checked.stdout).toMatch(/\S/);
    expect(checked.stderr).toBe("");

    const built = await run(root, ["build", "--out", "dist/templates.json"]);
    expect(built.code, built.stderr).toBe(0);
    expect(built.stdout).toContain(`to ${join(root, "dist/templates.json")}`);
    expect(built.stderr).toBe("");

    const rendered = await run(root, [
      "render",
      "people",
      "--fixture",
      "standard",
      "--format",
      "html",
      "--out",
      "out/people.html",
    ]);
    expect(rendered.code, rendered.stderr).toBe(0);
    expect(rendered.stdout.trim()).toBe(`Wrote ${join(root, "out/people.html")}`);
    expect(rendered.stderr).toBe("");
    expect(await readFile(join(root, "out/people.html"), "utf8")).toContain("<html");
  });

  it("exports pages themed by the project's theme.css and its samva:brand import", async () => {
    const root = await project(people({ body: '<p class="bg-card text-primary">Welcome</p>' }));
    await writeFile(
      join(root, "theme.css"),
      '@import "samva:brand";\n\n@theme {\n  --color-card: #f5f5f4;\n}\n',
    );
    const api = await startBrandApi();
    try {
      const exported = await run(root, ["export", "--dir", "emails", "--out", "out", "--json"], {
        SAMVA_API_KEY: "samva_sk_test_x",
        SAMVA_API_URL: api.url,
      });
      expect(exported.code, exported.stderr).toBe(0);
      expect(JSON.parse(exported.stdout).data).toMatchObject({
        action: "templates.export",
        ok: true,
      });
      const human = await run(root, ["export", "--dir", "emails", "--out", "out-human"], {
        SAMVA_API_KEY: "samva_sk_test_x",
        SAMVA_API_URL: api.url,
      });
      expect(human.code, human.stderr).toBe(0);
      expect(human.stdout).toContain("Out");
      expect(human.stdout).toContain("people");
      expect(human.stdout.trimStart().startsWith("{")).toBe(false);
      const html = await readFile(join(root, "out/templates/people/standard.html"), "utf8");
      expect(html).toContain("#f5f5f4");
      expect(html).toContain("#e11d48");
    } finally {
      await api.close();
    }
  });

  it("checks a brand through the CLI resolver using the project's environment", async () => {
    const root = await project(people({ body: brandedParagraph }));
    await writeFile(join(root, "theme.css"), '@import "samva:brand";\n');
    const api = await startBrandApi();
    try {
      await writeFile(
        join(root, ".env"),
        `SAMVA_API_KEY=samva_sk_test_x\nSAMVA_API_URL=${api.url}\n`,
      );
      const checked = await run(root, ["check", "--json"]);
      expect(checked.code, checked.stderr).toBe(0);
      expect(JSON.parse(checked.stdout).data.files[0].template.fixtures[0].email.html).toContain(
        "#e11d48",
      );
      expect(
        JSON.parse(await readFile(join(root, ".samva/brands/acme.json"), "utf8")),
      ).toMatchObject({ digest: "acme-digest" });
    } finally {
      await api.close();
    }
  });

  it("embeds the resolver in the bundled CLI artifact", async () => {
    const root = await project(people({ body: brandedParagraph }));
    await writeFile(join(root, "theme.css"), '@import "samva:brand";\n');
    const artifact = join(root, "cli.mjs");
    const bundled = await new Promise<number | null>((done, reject) => {
      const child = spawn("bun", ["build", BIN, "--outfile", artifact, "--target=bun"], {
        stdio: "ignore",
      });
      child.on("error", reject);
      child.on("close", done);
    });
    expect(bundled).toBe(0);
    const api = await startBrandApi();
    try {
      const checked = await run(
        root,
        ["check", "--json"],
        { SAMVA_API_KEY: "samva_sk_test_x", SAMVA_API_URL: api.url },
        artifact,
      );
      expect(checked.code, checked.stderr).toBe(0);
      expect(JSON.parse(checked.stdout).data.files[0].template.fixtures[0].email.html).toContain(
        "#e11d48",
      );
    } finally {
      await api.close();
    }
  });

  it("resolves the same Samva brand in a check watch session", async () => {
    const root = await project(people({ body: brandedParagraph }));
    await writeFile(join(root, "theme.css"), '@import "samva:brand";\n');
    const api = await startBrandApi();
    const child = spawn(
      "bun",
      ["run", "--no-env-file", BIN, "templates", "check", "--watch", "--jsonl"],
      {
        cwd: root,
        env: { ...environment(), SAMVA_API_KEY: "samva_sk_test_x", SAMVA_API_URL: api.url },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    const closed = new Promise<void>((done) => child.on("close", () => done()));
    try {
      const observation = await new Promise<string>((done, reject) => {
        const timeout = setTimeout(
          () => reject(new Error(`Watch did not check: ${stderr}`)),
          20_000,
        );
        child.on("error", reject);
        child.on("close", () => {
          clearTimeout(timeout);
          reject(new Error(`Watch exited: ${stderr}`));
        });
        child.stdout.on("data", (chunk) => {
          stdout += String(chunk);
          if (stdout.includes("\n")) {
            clearTimeout(timeout);
            done(stdout.split("\n")[0]!);
          }
        });
      });
      expect(JSON.parse(observation).data).toMatchObject({ ok: true, action: "templates.check" });
      expect(
        JSON.parse(await readFile(join(root, ".samva/brands/acme.json"), "utf8")),
      ).toMatchObject({ digest: "acme-digest" });
    } finally {
      child.kill("SIGTERM");
      await closed;
      await api.close();
    }
  });

  it("serves a branded editor through templates dev", async () => {
    const root = await project(people({ body: brandedParagraph }));
    await writeFile(join(root, "theme.css"), '@import "samva:brand";\n');
    const api = await startBrandApi();
    const child = spawn("bun", ["run", "--no-env-file", BIN, "templates", "dev", "--port", "0"], {
      cwd: root,
      env: { ...environment(), SAMVA_API_KEY: "samva_sk_test_x", SAMVA_API_URL: api.url },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    const closed = new Promise<void>((done) => child.on("close", () => done()));
    try {
      const url = await new Promise<string>((done, reject) => {
        const timeout = setTimeout(
          () => reject(new Error(`Editor did not start: ${stderr}`)),
          20_000,
        );
        child.on("error", reject);
        child.on("close", () => {
          clearTimeout(timeout);
          reject(new Error(`Editor exited: ${stderr}`));
        });
        child.stdout.on("data", (chunk) => {
          stdout += String(chunk);
          const found = /Samva template editor: (http:\/\/[^\s]+)/.exec(stdout)?.[1];
          if (found !== undefined) {
            clearTimeout(timeout);
            done(found);
          }
        });
      });
      const catalog = await fetch(new URL("api/templates", url)).then((response) =>
        response.json(),
      );
      expect(catalog.diagnostics).not.toContainEqual(
        expect.objectContaining({ severity: "error" }),
      );
      const opened = await fetch(new URL("api/document?id=emails/message/email.html", url)).then(
        (response) => response.json(),
      );
      expect(JSON.stringify(opened)).toContain("#e11d48");
      const capabilities = await fetch(new URL("api/capabilities", url)).then((response) =>
        response.json(),
      );
      expect(capabilities).toMatchObject({
        authenticated: true,
        editorAffordances: {
          authenticatedLabel: "API key set",
          publishingInstructions: { cta: { href: "https://samva.dev/docs/sml/authoring-html" } },
        },
      });
    } finally {
      child.kill("SIGTERM");
      await closed;
      await api.close();
    }
  });

  it("checks real inputs and writes every fixture with its schema and compiled template", async () => {
    const root = await project();
    await writeFile(
      join(root, "emails/helper.tsx"),
      "export const Signature = () => <p>Helper only</p>;",
    );
    const checked = await run(root, ["check", "--json"]);
    expect(checked.code, checked.stderr).toBe(0);
    const report = JSON.parse(checked.stdout);
    expect(report.data).toMatchObject({ ok: true, buildSchemaVersion: 5 });
    expect(report.data.files).toHaveLength(1);
    const built = await run(root, ["build", "--out", "dist/templates.json", "--json"]);
    expect(built.code, built.stderr).toBe(0);
    expect(JSON.parse(built.stdout).data.ok).toBe(true);
    const artifact = JSON.parse(await readFile(join(root, "dist/templates.json"), "utf8")) as {
      schemaVersion: number;
      result: BuildTemplatesResult;
    };
    expect(artifact.schemaVersion).toBe(5);
    const template = artifact.result.files[0]?.template;
    expect(template?.template).toBe("people");
    expect(template?.channels).toEqual(["email"]);
    expect(template?.source).toBe("emails/message/email.html");
    expect(template?.inputSchema["required"]).toEqual(["people"]);
    expect(template?.fixtures.map((fixture) => fixture.name)).toEqual(["standard", "other"]);
    expect(template?.fixtures[0]?.email?.html).toContain("Ada");
    expect(template?.fixtures[0]?.email?.html).not.toContain("Grace");
    expect(template?.fixtures[1]?.email?.subject).toBe("People: 1");
    expect(template?.fixtures[1]?.email?.text).toContain("Grace");
    expect(built.stdout).not.toContain("\u001b");
  });

  it("builds templates/ when no directory is named", async () => {
    const root = await project(people(), "templates");
    const checked = await run(root, ["check", "--json"]);
    expect(checked.code, checked.stderr).toBe(0);
    expect(JSON.parse(checked.stdout).data.files[0]).toMatchObject({
      id: "templates/message/email.html",
      ok: true,
    });
  });

  it("reports a TSX-only project with its upgrade recipe", async () => {
    const root = await project({ "welcome.tsx": tsx });
    const upgrade = DIAGNOSTIC_CODES["legacy-tsx-template"].upgrade;
    const checked = await run(root, ["check", "--json"]);
    expect(checked.code).toBe(1);
    const { data } = JSON.parse(checked.stdout);
    expect(data.problems).toContainEqual(
      expect.objectContaining({
        code: "legacy-tsx-template",
        severity: "error",
        file: "emails/welcome.tsx",
        upgrade,
      }),
    );
    const text = await run(root, ["check"]);
    expect(text.stderr).toContain("Nothing to build");
    expect(text.stderr).toContain("https://samva.dev/docs/sml/authoring-tsx");
    expect(text.stderr).toContain(`Upgrade: ${upgrade}`);
    const built = await run(root, ["build", "--out", "output.json"]);
    expect(built.code).toBe(1);
    expect(built.stderr).toContain("emails/welcome.tsx");
    await expect(access(join(root, "output.json"))).rejects.toThrow();
    const rendered = await run(root, ["render", "emails/welcome.tsx", "--fixture", "standard"]);
    expect(rendered.code).toBe(2);
    expect(rendered.stderr).toContain("emails/welcome.tsx is a TSX template");
  });

  it("refuses a part-converted project, listing each TSX file, and still previews a message", async () => {
    const root = await project({ ...people(), "welcome.tsx": tsx, "reset.tsx": tsx });
    const checked = await run(root, ["check", "--json"]);
    expect(checked.code).toBe(1);
    const { data } = JSON.parse(checked.stdout);
    expect(
      data.problems.map((problem: { code: string; severity: string; file: string }) => [
        problem.code,
        problem.severity,
        problem.file,
      ]),
    ).toEqual([
      ["legacy-tsx-template", "error", "emails/reset.tsx"],
      ["legacy-tsx-template", "error", "emails/welcome.tsx"],
    ]);
    const text = await run(root, ["check"]);
    expect(text.stderr).toContain("emails/reset.tsx");
    expect(text.stderr).toContain("emails/welcome.tsx");
    // The files share one upgrade recipe.
    expect(text.stderr.split("Upgrade: ")).toHaveLength(2);
    const built = await run(root, ["build", "--out", "output.json", "--json"]);
    expect(built.code).toBe(1);
    await expect(access(join(root, "output.json"))).rejects.toThrow();
    const exported = await run(root, ["export", "--out", "out", "--json"]);
    expect(exported.code).toBe(1);
    expect(exported.stdout + exported.stderr).toContain("legacy-tsx-template");
    const rendered = await run(root, ["render", "people", "--fixture", "standard"]);
    expect(rendered.code, rendered.stderr).toBe(0);
    expect(rendered.stdout).toContain("Subject: People: 2");
  });

  it("does not take a React file that defines no template for a TSX template", async () => {
    const root = await project({
      ...people(),
      "components/signature.tsx": "export const Signature = () => <p>Helper only</p>;\n",
    });
    const checked = await run(root, ["check", "--json"]);
    expect(checked.code, checked.stderr).toBe(0);
    expect(JSON.parse(checked.stdout).data.problems).toEqual([]);
  });

  it("builds a second language beside the first under its own id", async () => {
    const files = people();
    const root = await project({
      ...files,
      "message/email.hi.html": files["message/email.html"]!.replace(
        'lang="en"',
        'lang="hi"',
      ).replace("People:", "लोग:"),
    });
    const built = await run(root, ["build", "--out", "output.json", "--json"]);
    expect(built.code, built.stderr).toBe(0);
    const artifact = JSON.parse(await readFile(join(root, "output.json"), "utf8"));
    expect(
      artifact.result.files.map((file: { id: string; templateId: string }) => [
        file.id,
        file.templateId,
      ]),
    ).toEqual([
      ["emails/message/email.hi.html", "message-email-hi"],
      ["emails/message/email.html", "people"],
    ]);
    const rendered = await run(root, ["render", "message-email-hi", "--fixture", "standard"]);
    expect(rendered.code, rendered.stderr).toBe(0);
    expect(rendered.stdout).toContain("Subject: लोग: 2");
  });

  it("refuses two messages that share an id", async () => {
    const root = await project({ ...people(), ...alert });
    await writeFile(
      join(root, "sml.json"),
      JSON.stringify({
        ids: { "emails/message/email.html": "same", "emails/alert/email.html": "same" },
      }),
    );
    const checked = await run(root, ["check", "--json"]);
    expect(checked.code).toBe(1);
    expect(JSON.parse(checked.stdout).data.problems).toContainEqual(
      expect.objectContaining({
        code: "duplicate-template-id",
        message: expect.stringContaining("emails/alert/email.html"),
      }),
    );
  });

  it("reports an invalid non-default fixture and leaves no build artifact", async () => {
    const root = await project(people({ other: "invalid" }));
    const result = await run(root, ["build", "--out", "output.json", "--json"]);
    expect(result.code).toBe(1);
    const { data } = JSON.parse(result.stdout);
    expect(data.ok).toBe(false);
    expect(data.problems).toContainEqual(
      expect.objectContaining({
        code: "fixture-invalid",
        severity: "error",
        line: expect.any(Number),
        fix: expect.stringContaining("schema.json"),
        message: expect.stringContaining("other"),
      }),
    );
    await expect(access(join(root, "output.json"))).rejects.toThrow();
  });

  it("requires the actual asset serving base and uses it in the rendered fixture", async () => {
    const root = await project(people({ body: '<img src="./logo.svg" alt="Logo" />' }));
    await writeFile(
      join(root, "emails/message/logo.svg"),
      '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1" /></svg>',
    );
    const missing = await run(root, ["build", "--out", "output.json", "--json"]);
    expect(missing.code).toBe(1);
    expect(JSON.parse(missing.stdout).data.problems).toContainEqual(
      expect.objectContaining({ code: "missing-asset-base" }),
    );
    const built = await run(root, [
      "build",
      "--out",
      "output.json",
      "--asset-base",
      "https://cdn.example.test/email",
      "--json",
    ]);
    expect(built.code, built.stderr).toBe(0);
    const artifact = JSON.parse(await readFile(join(root, "output.json"), "utf8"));
    const template = artifact.result.files[0].template;
    expect(template.fixtures[0].email.html).toMatch(
      /https:\/\/cdn\.example\.test\/email\/[a-f0-9]{64}\.svg/,
    );
  });

  it("asks a render for the asset base once, and still names a template that is not there", async () => {
    const root = await project(
      people({ body: '<img src="./logo.svg" alt="Logo" /><img src="./mark.svg" alt="Mark" />' }),
    );
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1" /></svg>';
    await write(root, { "emails/message/logo.svg": svg, "emails/message/mark.svg": svg });
    const [byId, unknown] = await Promise.all([
      run(root, ["render", "people", "--fixture", "standard", "--json"]),
      run(root, ["render", "missing", "--fixture", "standard", "--json"]),
    ]);
    expect(byId.code).toBe(1);
    expect(byId.stdout).not.toContain("assets.invalid");
    const { diagnostics } = JSON.parse(byId.stdout).data;
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      code: "missing-asset-base",
      message: expect.stringContaining("samva templates snapshot people --fixture standard"),
      fix: expect.stringContaining("--asset-base"),
    });
    expect(unknown.code).toBe(1);
    expect(JSON.parse(unknown.stdout).data.diagnostics).toEqual([
      expect.objectContaining({
        code: "template-not-found",
        message: expect.stringContaining("Known templates: people."),
      }),
    ]);
  });

  it("builds SMS and WhatsApp bodies beside the email", async () => {
    const root = await project(alert);
    const built = await run(root, ["build", "--out", "output.json", "--json"]);
    expect(built.code, built.stderr).toBe(0);
    const artifact = JSON.parse(await readFile(join(root, "output.json"), "utf8"));
    const templates = artifact.result.files.map((file: { template: unknown }) => file.template);
    expect(templates).toMatchObject([
      { template: "alert-email", channels: ["email"] },
      { template: "alert-sms", channels: ["sms"], fixtures: [{ sms: "Your code is 123456" }] },
      {
        template: "alert-whatsapp",
        channels: ["whatsapp"],
        fixtures: [{ whatsapp: { body: "Order 123456 is ready." } }],
      },
    ]);
  });

  it("renders one fixture as text, html, json, and per channel", async () => {
    const root = await project(alert);
    const text = await run(root, ["render", "alert-email", "--fixture", "standard"]);
    expect(text.code, text.stderr).toBe(0);
    expect(text.stdout).toContain("Subject: Your code");
    expect(text.stdout).toContain("Code 123456");
    const html = await run(root, [
      "render",
      "alert-email",
      "--fixture",
      "standard",
      "--format",
      "html",
    ]);
    expect(html.stdout).toContain("<html");
    // The entry or the id names the channel, so `--channel` is not needed.
    for (const reference of ["emails/alert/sms.txt", "alert-sms"]) {
      const sms = await run(root, ["render", reference, "--fixture", "standard"]);
      expect(sms.stdout.trim(), sms.stderr).toBe("Your code is 123456");
    }
    const whatsapp = await run(root, [
      "render",
      "emails/alert/whatsapp.html",
      "--fixture",
      "standard",
      "--channel",
      "whatsapp",
    ]);
    expect(whatsapp.stdout.trim(), whatsapp.stderr).toBe("Order 123456 is ready.");
    const json = await run(root, [
      "render",
      "alert-email",
      "--fixture",
      "standard",
      "--json",
      "--out",
      "out/alert.json",
    ]);
    expect(json.code, json.stderr).toBe(0);
    expect(JSON.parse(json.stdout).data).toMatchObject({
      action: "templates.render",
      ok: true,
      template: "alert-email",
      subject: "Your code",
      diagnostics: [],
    });
    expect(JSON.parse(await readFile(join(root, "out/alert.json"), "utf8"))).toMatchObject({
      ok: true,
    });
  });

  it("renders --format json as a JSON document, with and without --out", async () => {
    const root = await project(alert);
    const printed = await run(root, [
      "render",
      "alert-email",
      "--fixture",
      "standard",
      "--format",
      "json",
    ]);
    expect(printed.code, printed.stderr).toBe(0);
    expect(JSON.parse(printed.stdout)).toMatchObject({
      action: "templates.render",
      ok: true,
      template: "alert-email",
      subject: "Your code",
    });

    const written = await run(root, [
      "render",
      "alert-email",
      "--fixture",
      "standard",
      "--format",
      "json",
      "--out",
      "out/format.json",
    ]);
    expect(written.code, written.stderr).toBe(0);
    expect(JSON.parse(written.stdout)).toMatchObject({
      ok: true,
      out: join(root, "out/format.json"),
    });
    expect(JSON.parse(await readFile(join(root, "out/format.json"), "utf8"))).toMatchObject({
      ok: true,
      template: "alert-email",
    });
  });

  it("lists the valid names when the template or fixture is unknown", async () => {
    const root = await project(alert);
    const noTemplate = await run(root, ["render", "missing", "--fixture", "standard"]);
    expect(noTemplate.code).toBe(1);
    expect(noTemplate.stderr).toContain("template-not-found");
    expect(noTemplate.stderr).toContain("alert");
    const noFixture = await run(root, ["render", "alert-email", "--fixture", "nope", "--json"]);
    expect(noFixture.code).toBe(1);
    const { data } = JSON.parse(noFixture.stdout);
    expect(data.ok).toBe(false);
    expect(data.diagnostics[0]).toMatchObject({ code: "unknown-fixture", severity: "error" });
    expect(data.diagnostics[0].message).toContain("standard");
  });

  it("keeps init as a credential-free dry-run over the server starter request", async () => {
    const root = await project();
    const result = await run(root, [
      "init",
      "--name",
      "New email",
      "--gallery-template",
      "unvalidated-starter",
      "--dir",
      "new-email",
      "--dry-run",
      "--json",
    ]);
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).data).toMatchObject({
      action: "templates.init",
      dryRun: true,
      request: { name: "New email", galleryTemplateId: "unvalidated-starter" },
    });
    await expect(access(join(root, "new-email"))).rejects.toThrow();
  });

  it("keys the generated idempotency key by starter so a changed starter is a new project", async () => {
    const root = await project();
    const key = async (starter: string | undefined) => {
      const result = await run(root, [
        "init",
        "--name",
        "New email",
        "--dir",
        "new-email",
        ...(starter === undefined ? [] : ["--gallery-template", starter]),
        "--dry-run",
        "--json",
      ]);
      expect(result.code, result.stderr).toBe(0);
      return JSON.parse(result.stdout).data.idempotencyKey as string;
    };

    const [none, a, b, aAgain] = [
      await key(undefined),
      await key("a"),
      await key("b"),
      await key("a"),
    ];
    expect(new Set([none, a, b]).size).toBe(3);
    expect(aAgain).toBe(a);
  });
});
