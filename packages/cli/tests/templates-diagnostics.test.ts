import { describe, expect, it } from "@effect/vitest";

import { reportDiagnostic } from "../src/commands/templates/diagnostics";

describe("reportDiagnostic fixes for local commands", () => {
  const finding = (code: string, fix?: string) => ({
    code,
    severity: "error" as const,
    message: "m",
    origins: [],
    ...(fix === undefined ? {} : { fix }),
  });

  it("names Samva's published asset origin for a missing --asset-base", () => {
    expect(reportDiagnostic(finding("missing-asset-base"), { file: "." }).fix).toContain(
      "--asset-base https://cdn.samva.dev",
    );
  });

  it("keeps the compiler's account of which files are entries", () => {
    const entries = "An entry is email.html, whatsapp.html or sms.txt in its own directory.";
    const reported = reportDiagnostic(finding("no-template", entries), {
      file: "templates/notes.html",
    });
    expect(reported).toMatchObject({ file: "templates/notes.html", fix: entries });
  });

  it("keeps the compiler's fix for every other finding", () => {
    expect(reportDiagnostic(finding("unsupported-element", "Use <Text>."), { file: "." }).fix).toBe(
      "Use <Text>.",
    );
  });
});
