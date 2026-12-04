import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";

import { runCli } from "./support/run-cli";

let root: string;
let configHome: string;
let project: string;
let nested: string;
let unrelated: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "samva-folder-org-"));
  configHome = join(root, "config");
  project = join(root, "project");
  nested = join(project, "app", "src");
  unrelated = join(root, "other-project");
  await Promise.all([
    mkdir(join(configHome, "samva"), { recursive: true }),
    mkdir(join(project, ".samva"), { recursive: true }),
    mkdir(nested, { recursive: true }),
    mkdir(unrelated, { recursive: true }),
  ]);
  await writeFile(
    join(configHome, "samva", "config.json"),
    JSON.stringify({
      version: 2,
      profiles: { default: { orgSlug: "profile-org", credentialIdentity: "none" } },
    }),
  );
  await writeFile(join(project, ".samva", "org"), "project-org\n");
});

afterEach(async () => rm(root, { recursive: true, force: true }));

describe("folder organization selection", () => {
  it.each([
    ["flag", "flag-org"],
    ["env", "env-org"],
    ["folder", "project-org"],
    ["profile", "profile-org"],
  ])("reports the %s layer", async (source, slug) => {
    const result = await runCli(
      ["profile", "show", "--json", ...(source === "flag" ? ["--org", slug] : [])],
      {
        configHome,
        cwd: source === "profile" ? unrelated : nested,
        env: source === "flag" || source === "env" ? { SAMVA_ORG: "env-org" } : undefined,
      },
    );
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).data).toMatchObject({
      activeOrgSlug: slug,
      orgSource: source,
      orgSlug: "profile-org",
    });
  });

  it("pins the nearest folder, clears only that pin and keeps profile writes independent", async () => {
    const invoke = (args: string[], cwd = nested) => runCli(args, { configHome, cwd });
    const pin = await invoke(["org", "use", "nested-org", "--here", "--json"]);
    expect(pin.code, pin.stderr).toBe(0);
    expect(JSON.parse(pin.stdout).data).toMatchObject({ source: "folder", slug: "nested-org" });
    expect(await readFile(join(nested, ".samva", "org"), "utf8")).toBe("nested-org\n");

    const setProfile = await invoke(["org", "use", "new-profile-org"]);
    expect(setProfile.code, setProfile.stderr).toBe(0);
    const pinned = await invoke(["profile", "show"]);
    expect(pinned.stdout).toContain("nested-org");
    expect(pinned.stdout).toContain("folder");

    const clear = await invoke(["org", "use", "--here", "--clear"]);
    expect(clear.code, clear.stderr).toBe(0);
    const parent = await invoke(["profile", "show", "--json"]);
    expect(JSON.parse(parent.stdout).data).toMatchObject({
      activeOrgSlug: "project-org",
      orgSource: "folder",
      orgSlug: "new-profile-org",
    });
    const elsewhere = await invoke(["profile", "show", "--json"], unrelated);
    expect(JSON.parse(elsewhere.stdout).data).toMatchObject({
      activeOrgSlug: "new-profile-org",
      orgSource: "profile",
    });
  });

  it("keeps API key execution outside the folder pin", async () => {
    const result = await runCli(["profile", "show", "--json"], {
      configHome,
      cwd: nested,
      env: { SAMVA_API_KEY: "test-key" },
    });
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).data).toMatchObject({ orgSource: "apiKey" });
    expect(JSON.parse(result.stdout).data).not.toHaveProperty("activeOrgSlug");
  });

  it("reports an invalid nearest pin and can clear it without reading it", async () => {
    const pin = join(project, ".samva", "org");
    await writeFile(pin, "two words\n");
    const invalid = await runCli(["profile", "show", "--json"], { configHome, cwd: nested });
    expect(invalid.code).toBe(2);
    expect(JSON.parse(invalid.stderr)).toMatchObject({
      reason: "invalid_folder_org",
      message: expect.stringContaining("/project/.samva/org"),
    });
    const profile = await runCli(["org", "use", "updated-profile-org"], {
      configHome,
      cwd: nested,
    });
    expect(profile.code, profile.stderr).toBe(0);
    const clear = await runCli(["org", "use", "--here", "--clear"], { configHome, cwd: project });
    expect(clear.code, clear.stderr).toBe(0);
    const cleared = await runCli(["profile", "show", "--json"], { configHome, cwd: nested });
    expect(JSON.parse(cleared.stdout).data).toMatchObject({
      activeOrgSlug: "updated-profile-org",
      orgSource: "profile",
    });
  });
});
