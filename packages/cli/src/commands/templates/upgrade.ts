import {
  formatReportedDiagnostic,
  type ReportedDiagnostic,
} from "@samva/core/shared/template-diagnostics";

/** The compiler's code for a TSX template. */
export const LEGACY_FINDING = "legacy-tsx-template";

export const UPGRADE_GUIDE = "https://samva.dev/docs/sml/authoring-tsx";

/** Each finding as text. An upgrade recipe several files share is printed once. */
export const formatFindings = (diagnostics: readonly ReportedDiagnostic[]): readonly string[] => {
  const printed = new Set<string>();
  return diagnostics.map((diagnostic) => {
    const { upgrade, ...rest } = diagnostic;
    if (upgrade === undefined || printed.has(upgrade)) return formatReportedDiagnostic(rest);
    printed.add(upgrade);
    return formatReportedDiagnostic(diagnostic);
  });
};
