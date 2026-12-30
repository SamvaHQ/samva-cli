import { join } from "node:path";

import {
  formatReportedDiagnostic,
  type ReportedDiagnostic,
} from "@samva/core/shared/template-diagnostics";
import {
  isLegacyTemplateEntryPath,
  legacyTemplateEntryMessage,
  readTemplateEntry,
  TEMPLATE_ENTRY_ROOTS,
  type TemplateEntry,
} from "@samva/core/templates/entry-path";
import {
  identifyTemplateEntries,
  TEMPLATE_PROJECT_CONFIG,
  type IdentifiedTemplateEntry,
} from "@samva/core/templates/project-config";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

import { CliUsageError, SamvaCliError } from "../../errors";
import { reportDiagnostic } from "./diagnostics";

/** A path as entries are recorded: relative to the project root, without a leading `./`. */
export const projectPath = (value: string): string => value.replace(/^\.\//, "");

export const ENTRY_EXAMPLE = "templates/welcome/email.html";

/** Why a value is not an entry path, and what to pass instead. */
export const notAnEntryMessage = (value: string): string =>
  isLegacyTemplateEntryPath(projectPath(value))
    ? legacyTemplateEntryMessage(projectPath(value))
    : `${value} is not a template entry. Pass an email.html, whatsapp.html or sms.txt file under ${TEMPLATE_ENTRY_ROOTS.join("/ or ")}/, such as ${ENTRY_EXAMPLE}.`;

/** Refuse a TSX entry by name, with the way to convert it. */
export const refuseLegacyEntry = (reference: string): Effect.Effect<void, CliUsageError> => {
  const path = projectPath(reference);
  return isLegacyTemplateEntryPath(path)
    ? Effect.fail(
        new CliUsageError({
          code: "legacy_template",
          message: legacyTemplateEntryMessage(path),
        }),
      )
    : Effect.void;
};

/** The message files under the entry roots, and `sml.json`. Ids come from paths and pins alone. */
const readEntryFiles = async (root: string): Promise<Record<string, string>> => {
  const files: Record<string, string> = {};
  const pattern = new Bun.Glob(`{${TEMPLATE_ENTRY_ROOTS.join(",")}}/**/*.{html,txt}`);
  for await (const path of pattern.scan({ cwd: root })) files[path] = "";
  const config = Bun.file(join(root, TEMPLATE_PROJECT_CONFIG));
  if (await config.exists()) files[TEMPLATE_PROJECT_CONFIG] = await config.text();
  return files;
};

const describe = (diagnostics: readonly ReportedDiagnostic[]): string =>
  diagnostics.map(formatReportedDiagnostic).join("\n");

/**
 * Every entry of the project in the working directory with the id it is published under. A target
 * not written yet is counted, so it can be registered before its file exists.
 */
export const localEntries = (
  target?: TemplateEntry,
): Effect.Effect<ReadonlyMap<string, IdentifiedTemplateEntry>, SamvaCliError> =>
  Effect.gen(function* () {
    const files = yield* Effect.tryPromise({
      try: () => readEntryFiles(process.cwd()),
      catch: (cause) =>
        new SamvaCliError({ message: `Could not read the project's templates: ${String(cause)}` }),
    });
    if (target !== undefined) files[target.path] ??= "";
    const identified = identifyTemplateEntries(files);
    if (Result.isFailure(identified)) {
      return yield* new SamvaCliError({
        message: describe(
          identified.failure.map((diagnostic) =>
            reportDiagnostic(diagnostic, { file: TEMPLATE_PROJECT_CONFIG }),
          ),
        ),
      });
    }
    return identified.success;
  });

/**
 * The channel an entry path or local id names, or `undefined` when the project's files do not say.
 * A project whose ids cannot be read is left to the compiler, which reports why.
 */
export const localChannel = (
  reference: string,
): Effect.Effect<TemplateEntry["channel"] | undefined> => {
  const entry = readTemplateEntry(projectPath(reference));
  if (entry !== undefined) return Effect.succeed(entry.channel);
  return localEntries().pipe(
    Effect.map(
      (entries) => [...entries.values()].find((candidate) => candidate.id === reference)?.channel,
    ),
    Effect.catchTag("SamvaCliError", () => Effect.undefined),
  );
};
