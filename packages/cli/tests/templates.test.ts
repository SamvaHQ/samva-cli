import { describe, expect, it } from "@effect/vitest";
import type { BuildTemplatesResult } from "@samva/vite/build";

import {
  collectBuildProblems,
  isSuccessfulBuild,
  toTemplateBuildArtifact,
} from "../src/commands/templates";
import { formatFindings } from "../src/commands/templates/upgrade";

const diagnostic = (
  code: string,
  severity: "error" | "warning",
  extra: Record<string, unknown> = {},
) => ({ code, severity, message: `${code} message`, origins: [], ...extra });

const okTemplate = {
  template: "welcome",
  channels: ["email" as const],
  ok: true,
  source: "templates/welcome/email.html",
  inputSchema: {},
  compiled: { sml: 2 as const, template: "welcome", schema: {} },
  fixtures: [],
  diagnostics: [],
  compatibility: [],
};

const okFile = {
  id: "templates/welcome/email.html",
  kind: "html" as const,
  ok: true,
  diagnostics: [],
};

const result = (files: BuildTemplatesResult["files"], ok = true): BuildTemplatesResult => ({
  compilerVersion: "@samva/markup@0.1.0",
  files,
  diagnostics: [],
  ok,
});

describe("isSuccessfulBuild", () => {
  it("fails on an entry that did not compile and on an empty directory", () => {
    const failed = result(
      [
        {
          id: "templates/welcome/email.html",
          kind: "html",
          ok: false,
          diagnostics: [
            diagnostic("invalid-template", "error", {
              origins: [
                { fileName: "templates/welcome/email.html", lineNumber: 5, columnNumber: 9 },
              ],
              fix: "Declare an id.",
            }),
          ],
        },
      ],
      false,
    );
    expect(isSuccessfulBuild(failed)).toBe(false);
    expect(collectBuildProblems(failed)).toEqual([
      expect.objectContaining({
        file: "templates/welcome/email.html",
        phase: "compile",
        severity: "error",
        code: "invalid-template",
        line: 5,
        column: 9,
        range: { start: { line: 5, column: 9 } },
        fix: "Declare an id.",
      }),
    ]);
    expect(isSuccessfulBuild(result([]))).toBe(false);
  });

  it("attributes fixture errors to their fixture and separates compatibility findings", () => {
    const built = result(
      [
        {
          ...okFile,
          ok: false,
          template: {
            ...okTemplate,
            ok: false,
            fixtures: [
              {
                name: "other",
                input: {},
                ok: false,
                diagnostics: [diagnostic("invalid-fixture", "error")],
              },
            ],
            compatibility: [
              diagnostic("caniemail/css-gap", "warning"),
              diagnostic("caniemail/css-blocked", "error"),
            ],
          },
        },
      ],
      false,
    );
    expect(collectBuildProblems(built)).toEqual([
      expect.objectContaining({ code: "invalid-fixture", fixture: "other", phase: "compile" }),
      expect.objectContaining({ code: "caniemail/css-blocked", phase: "compatibility" }),
    ]);
  });

  it("accepts a clean build and carries a compiler edit through unchanged", () => {
    const edit = { range: { start: 1, end: 2 }, text: "x" };
    const clean = result([{ ...okFile, template: okTemplate }]);
    expect(isSuccessfulBuild(clean)).toBe(true);
    const withEdit = result(
      [{ ...okFile, ok: false, diagnostics: [diagnostic("needs-edit", "error", { edit })] }],
      false,
    );
    expect(collectBuildProblems(withEdit)[0]).toMatchObject({ edit });
  });
});

describe("toTemplateBuildArtifact", () => {
  it("versions the build payload without dropping its artifacts", () => {
    const built = result([{ ...okFile, template: okTemplate }]);
    expect(toTemplateBuildArtifact(built)).toEqual({
      schemaVersion: 5,
      compilerVersion: "@samva/markup@0.1.0",
      result: built,
    });
  });
});

describe("formatFindings", () => {
  it("prints each file's finding and the upgrade recipe they share once", () => {
    const finding = (file: string) => ({
      file,
      line: 1,
      column: 10,
      code: "legacy-tsx-template",
      severity: "error" as const,
      message: `${file} is a TSX template.`,
      upgrade: "Write email.html.",
    });
    expect(
      formatFindings([finding("templates/reset.tsx"), finding("templates/welcome.tsx")]),
    ).toEqual([
      "templates/reset.tsx:1:10 error legacy-tsx-template: templates/reset.tsx is a TSX template.\n  Upgrade: Write email.html.",
      "templates/welcome.tsx:1:10 error legacy-tsx-template: templates/welcome.tsx is a TSX template.",
    ]);
  });
});
