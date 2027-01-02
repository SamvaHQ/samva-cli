import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  CHANNEL_VALUES,
  TEMPLATE_CATEGORY_VALUES,
  TEMPLATE_STATUS_VALUES,
} from "@samva/core/shared/enums";
import type { ReportedDiagnostic } from "@samva/core/shared/template-diagnostics";
import { TemplateProjectLifecycleFilter } from "@samva/core/templates/project";
import type { BuildTemplatesResult, TemplateBuildSession } from "@samva/vite/build";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { identity } from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Templates from "samva/effect/templates";

import { CliResultError, CliUsageError, SamvaCliError, toCliApiError } from "../errors";
import { getClientProvider } from "../lib/client";
import { yesFlag } from "../lib/confirm";
import { deriveOverride, withContractRead } from "../lib/derive/curated";
import { namespaceField, namespaceFlag } from "../lib/namespace";
import { jsonFlag, objectRows, printFields, printJson, printJsonLine } from "../lib/output";
import { isJsonLinesRequested, outputModeFromArgv } from "../lib/runtime";
import { devCommand } from "./templates/dev-command";
import { reportDiagnostic } from "./templates/diagnostics";
import { familiesCommand } from "./templates/families-command";
import { assetBaseFlag, dirFlag } from "./templates/flags";
import { fromBriefCommand } from "./templates/from-brief-command";
import { fromWebsiteCommand } from "./templates/from-website-command";
import { buildDir } from "./templates/local-build";
import { exportProject } from "./templates/local-export";
import { add, clone, credential, init, move, publish } from "./templates/project";
import * as Projects from "./templates/projects-command";
import { renderCommand } from "./templates/render-command";
import { shareLinkCommand } from "./templates/share-link-command";
import { snapshotCommand } from "./templates/snapshot-command";
import { suggestCommand } from "./templates/suggest-command";
import {
  invocationEnv,
  loadSamvaBrandResolver,
  requireCompatibleToolchain,
  toolchainFailure,
  type ToolchainEffect,
} from "./templates/toolchain";
import { transferCommand } from "./templates/transfer-command";
import { typesCommand } from "./templates/types-command";
import { formatFindings, LEGACY_FINDING, UPGRADE_GUIDE } from "./templates/upgrade";
import { workspaceCommand } from "./templates/workspace";

/**
 * `samva templates init/clone/dev/check/render/snapshot/build/publish` — the
 * local-repository authoring workflow for HTML and text templates. `init` and `clone`
 * materialize a canonical Git-backed project; `check` and `build` validate it without
 * writing to the platform; `publish` publishes one exact, clean Git commit.
 *
 * Project metadata remains available through list/get/create/update/delete for
 * automation that needs it. Source history and publication are Git operations.
 */

const dryRunFlag = Flag.Boolean("dry-run").pipe(
  Flag.withDescription("Preview without changing remote state"),
  Flag.withDefault(false),
);

const templateIdArgument = Argument.String("id").pipe(
  Argument.withDescription("Remote template id"),
);
const parseObject = (raw: string, flag: string) =>
  Effect.try({
    try: () => JSON.parse(raw) as unknown,
    catch: () => new SamvaCliError({ message: `${flag} must be a valid JSON object.` }),
  }).pipe(
    Effect.filterOrFail(
      (value): value is Record<string, unknown> =>
        Predicate.isObject(value) && !Array.isArray(value),
      () => new SamvaCliError({ message: `${flag} must be a non-null JSON object.` }),
    ),
  );
const decodePayload = <A>(raw: string, flag: string, schema: Schema.Codec<A, unknown>) =>
  parseObject(raw, flag).pipe(
    Effect.flatMap((input) =>
      Schema.decodeEffect(schema)(input, { onExcessProperty: "error", errors: "all" }),
    ),
    Effect.mapError((error) =>
      Schema.is(SamvaCliError)(error)
        ? error
        : new SamvaCliError({ message: `${flag} does not match the API schema: ${String(error)}` }),
    ),
  );

const createProjectBuildSession = (dir: string | undefined, assetBase: string | undefined) =>
  Effect.gen(function* () {
    yield* requireCompatibleToolchain(
      `Could not start template watch${dir === undefined ? "" : ` in ${dir}`}`,
    );
    const selection = yield* invocationEnv;
    return yield* Effect.tryPromise({
      try: async (): Promise<TemplateBuildSession> => {
        const entry = Bun.resolveSync("@samva/vite/build", process.cwd());
        const projectBuild = (await import(
          pathToFileURL(entry).href
        )) as typeof import("@samva/vite/build");
        const { createBrandResolver, loadBrandEnv } = await loadSamvaBrandResolver(process.cwd());
        const projectBrand = await import(
          pathToFileURL(Bun.resolveSync("@samva/markup/brand", process.cwd())).href
        );
        return projectBuild.createTemplateBuildSession({
          brandResolver: createBrandResolver({
            root: process.cwd(),
            env: { ...(await loadBrandEnv(process.cwd())), ...selection },
          }),
          brandPlugin: projectBrand.samvaBrandPlugin,
          root: process.cwd(),
          ...(dir === undefined ? {} : { dir: resolve(dir) }),
          ...(assetBase === undefined ? {} : { assetBase }),
        });
      },
      catch: (cause) =>
        new SamvaCliError({
          message: toolchainFailure(
            String(cause),
            `Could not start template watch${dir === undefined ? "" : ` in ${dir}`}`,
          ),
        }),
    });
  });

const validateTemplatesDir = (dir: string): Effect.Effect<void, SamvaCliError> =>
  Effect.tryPromise({
    try: async () => {
      const info = await stat(dir);
      if (!info.isDirectory()) {
        return Promise.reject(new SamvaCliError({ message: `${dir} is not a directory.` }));
      }
      await access(dir, constants.R_OK);
    },
    catch: (cause) => {
      if (Schema.is(SamvaCliError)(cause)) return cause;
      const code = (cause as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        return new SamvaCliError({ message: `Template directory ${dir} does not exist.` });
      }
      if (code === "EACCES" || code === "EPERM") {
        return new SamvaCliError({ message: `Template directory ${dir} is not readable.` });
      }
      return new SamvaCliError({
        message: `Could not read template directory ${dir}: ${String(cause)}`,
      });
    },
  });

type TemplateCheckPhase = "compile" | "compatibility" | "project" | "watch";

/** A finding that fails a check or build: the reported diagnostic plus where it arose. */
export interface TemplateCheckProblem extends ReportedDiagnostic {
  readonly phase: TemplateCheckPhase;
}

const problemOf = (
  phase: TemplateCheckPhase,
  diagnostic: Parameters<typeof reportDiagnostic>[0],
  context: { readonly file: string; readonly fixture?: string | undefined },
): TemplateCheckProblem => ({ ...reportDiagnostic(diagnostic, context), phase });

const compatibilityFindings = (
  result: BuildTemplatesResult,
  severity: "error" | "warning",
): ReadonlyArray<TemplateCheckProblem> =>
  result.files.flatMap((file) =>
    (file.template?.compatibility ?? [])
      .filter((diagnostic) => diagnostic.severity === severity)
      .map((diagnostic) => problemOf("compatibility", diagnostic, { file: file.id })),
  );

/** Compile warnings that are not client-compatibility findings. */
const compileWarnings = (result: BuildTemplatesResult): ReadonlyArray<TemplateCheckProblem> =>
  result.files.flatMap((file) =>
    file.diagnostics
      .filter((diagnostic) => diagnostic.severity === "warning")
      .map((diagnostic) => problemOf("compile", diagnostic, { file: file.id })),
  );

/** Every error that fails a local check: project, compile, fixture and compatibility findings. */
export const collectBuildProblems = (
  result: BuildTemplatesResult,
): ReadonlyArray<TemplateCheckProblem> => [
  ...result.diagnostics
    .filter((diagnostic) => diagnostic.severity === "error")
    .map((diagnostic) => problemOf("project", diagnostic, { file: "." })),
  ...result.files.flatMap((file) => [
    ...file.diagnostics
      .filter((diagnostic) => diagnostic.severity === "error")
      .map((diagnostic) => problemOf("compile", diagnostic, { file: file.id })),
    ...(file.template?.fixtures ?? []).flatMap((fixture) =>
      fixture.diagnostics
        .filter((diagnostic) => diagnostic.severity === "error")
        .map((diagnostic) =>
          problemOf("compile", diagnostic, { file: file.id, fixture: fixture.name }),
        ),
    ),
  ]),
  ...compatibilityFindings(result, "error"),
];

export const isSuccessfulBuild = (result: BuildTemplatesResult): boolean =>
  result.files.length > 0 && result.ok && collectBuildProblems(result).length === 0;

export interface TemplateBuildArtifact {
  readonly schemaVersion: 5;
  readonly compilerVersion: string;
  readonly result: BuildTemplatesResult;
}

export const toTemplateBuildArtifact = (result: BuildTemplatesResult): TemplateBuildArtifact => ({
  schemaVersion: 5,
  compilerVersion: result.compilerVersion,
  result,
});

/** Why a build compiled nothing, or `undefined` when its findings say something more useful. */
const nothingToBuild = (
  result: BuildTemplatesResult,
  dir: string | undefined,
): string | undefined => {
  if (result.files.length > 0) return undefined;
  if (result.diagnostics.some((diagnostic) => diagnostic.code === LEGACY_FINDING))
    return `Nothing to build: the templates here are TSX, and Samva builds HTML and text. Convert them: ${UPGRADE_GUIDE}.`;
  return result.diagnostics.every((diagnostic) => diagnostic.code === "no-template")
    ? `No templates found in ${dir ?? "templates/ or emails/"}. A message is a directory with email.html, whatsapp.html or sms.txt, such as templates/welcome/email.html.`
    : undefined;
};

// ── check ─────────────────────────────────────────────────────────────────────

interface TemplateCheckObservation {
  readonly ok: boolean;
  readonly message: string;
  readonly problems: readonly TemplateCheckProblem[];
  readonly payload: Readonly<Record<string, unknown>>;
}

const observeTemplateCheck = (
  dir: string | undefined,
  build: () => ToolchainEffect<BuildTemplatesResult>,
): ToolchainEffect<TemplateCheckObservation> =>
  Effect.gen(function* () {
    const built = yield* build();
    const problems = collectBuildProblems(built);
    const ok = isSuccessfulBuild(built);
    const compilerVersion = built.compilerVersion;
    const warnings = compatibilityFindings(built, "warning");
    const message = ok
      ? `compiler ${compilerVersion} · ${built.files.length} template(s) compiled · ${warnings.length} compatibility warning(s)`
      : (nothingToBuild(built, dir) ?? `Template check failed (${problems.length} problem(s)).`);
    return {
      ok,
      message,
      problems,
      payload: {
        action: "templates.check",
        ok,
        phase: ok ? "complete" : "templates",
        compilerVersion,
        buildSchemaVersion: 5,
        files: built.files,
        problems,
        warnings: compileWarnings(built),
        compatibility: {
          errors: problems.filter((problem) => problem.phase === "compatibility").length,
          warnings: warnings.length,
          findings: warnings,
        },
      },
    };
  });

const watchTemplateChecks = (
  dir: string | undefined,
  assetBase: string | undefined,
): ToolchainEffect<void> =>
  Effect.acquireUseRelease(
    createProjectBuildSession(dir, assetBase),
    (session) => {
      let sequence = 0;

      const build = (): Effect.Effect<BuildTemplatesResult, SamvaCliError> =>
        Effect.tryPromise({
          try: () => session.build(),
          catch: (cause) =>
            new SamvaCliError({ message: `Could not rebuild templates: ${String(cause)}` }),
        });
      const observe = () =>
        observeTemplateCheck(dir, build).pipe(
          Effect.catch((error) => {
            const problem: TemplateCheckProblem = {
              file: dir ?? ".",
              phase: "watch",
              code: "watch-rebuild-error",
              severity: "error",
              message: error.message,
            };
            return Effect.succeed({
              ok: false,
              message: error.message,
              problems: [problem],
              payload: {
                action: "templates.check",
                ok: false,
                phase: "watch",
                problems: [problem],
              },
            });
          }),
        );
      const emit = (observation: TemplateCheckObservation): Effect.Effect<void, SamvaCliError> => {
        sequence += 1;
        if (isJsonLinesRequested()) {
          const files = observation.payload["files"] as BuildTemplatesResult["files"] | undefined;
          return printJsonLine({
            ...observation.payload,
            message: observation.message,
            ...(files === undefined
              ? {}
              : {
                  files: files.map((file) => ({
                    id: file.id,
                    kind: file.kind,
                    ok: file.ok,
                    ...(file.template === undefined
                      ? {}
                      : {
                          template: file.template.template,
                          channels: file.template.channels,
                        }),
                  })),
                }),
            observation: sequence,
            observedAt: new Date().toISOString(),
          });
        }
        if (outputModeFromArgv(process.argv.slice(2)) === "quiet") return Effect.void;
        return Effect.sync(() => {
          const status = observation.ok ? "✓" : "✗";
          process.stdout.write(`${status} ${observation.message}\n`);
          for (const line of formatFindings(observation.problems)) {
            process.stdout.write(`  ${line}\n`);
          }
        });
      };

      // The listener is registered before the first check is queued, so an edit
      // made during that check still schedules another. Changes settle for 75ms,
      // and changes that arrive while a check runs coalesce into one follow-up.
      return Stream.callback<void>((queue) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            const unsubscribe = session.subscribe(() => Queue.offerUnsafe(queue, undefined));
            Queue.offerUnsafe(queue, undefined);
            return unsubscribe;
          }),
          (unsubscribe) => Effect.sync(unsubscribe),
        ),
      ).pipe(
        Stream.debounce("75 millis"),
        Stream.buffer({ capacity: 1, strategy: "sliding" }),
        Stream.runForEach(() => Effect.flatMap(observe(), emit)),
      );
    },
    (session) => Effect.promise(() => session.close()),
  );

const check = Command.make("check", {
  dir: dirFlag,
  json: jsonFlag,
  assetBase: assetBaseFlag,
  watch: Flag.Boolean("watch").pipe(
    Flag.withDescription(
      "Continuously re-run checks as project files change; machine output is --jsonl, and --json with --watch exits 2",
    ),
    Flag.withDefault(false),
  ),
}).pipe(
  Command.withDescription(
    "Compile local HTML and text templates, render every example, and report located findings. With --json, each finding in problems carries code, severity, message, file, line and column, and, where the compiler has them, range, fix, a machine-applicable edit, and upgrade (how to convert a TSX template). A project that still defines a TSX template fails. A failed check exits 1 and still carries the result",
  ),
  Command.withExamples([
    {
      command: "samva templates check",
      description: "Check the templates in templates/ and emails/ without writing files",
    },
    {
      command: "samva templates check --json",
      description: "Print the check result as JSON",
    },
    {
      command: "samva templates check --asset-base https://cdn.example.com/email",
      description: "Check imported assets against their actual HTTPS serving base",
    },
    {
      command: "samva templates check --watch",
      description: "Continuously check templates and dependencies",
    },
    {
      command: "samva templates check --watch --jsonl",
      description: "Stream one machine-readable result per observation",
    },
  ]),
  Command.withHandler(({ dir, json, watch, assetBase }) =>
    Effect.gen(function* () {
      const dirValue = Option.getOrUndefined(dir);
      if (dirValue !== undefined) yield* validateTemplatesDir(dirValue);
      // Before anything builds: on another release line the version is the answer.
      yield* requireCompatibleToolchain(
        `Could not check templates${dirValue === undefined ? "" : ` in ${dirValue}`}`,
      );
      if (watch) {
        if (json && !isJsonLinesRequested()) {
          return yield* new CliUsageError({
            code: "watch_requires_jsonl",
            message: "--watch uses --jsonl for machine output; --json remains one-shot.",
          });
        }
        return yield* watchTemplateChecks(dirValue, Option.getOrUndefined(assetBase));
      }

      const observation = yield* observeTemplateCheck(dirValue, () =>
        buildDir(dirValue, Option.getOrUndefined(assetBase)),
      );
      if (!observation.ok) {
        if (json) {
          return yield* new CliResultError({
            code: "template_check_failed",
            message: observation.message,
            result: observation.payload,
            human: observation.message,
          });
        }
        for (const line of formatFindings(observation.problems)) {
          yield* Console.error(line);
        }
        return yield* new SamvaCliError({ message: observation.message });
      }

      if (json) {
        yield* printJson(observation.payload);
      } else {
        yield* Console.log(observation.message);
      }
    }).pipe(json ? Effect.provideService(References.MinimumLogLevel, "None") : identity),
  ),
);

// ── build ─────────────────────────────────────────────────────────────────────

const writeJsonFile = (
  target: string,
  value: unknown,
): Effect.Effect<void, SamvaCliError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.makeDirectory(dirname(target), { recursive: true });
    yield* fs.writeFileString(target, `${JSON.stringify(value, null, 2)}\n`);
  }).pipe(
    Effect.mapError(
      (cause) =>
        new SamvaCliError({
          message: `Could not write ${target}: ${String(cause)}`,
        }),
    ),
  );

const build = Command.make("build", {
  dir: dirFlag,
  assetBase: assetBaseFlag,
  out: Flag.File("out").pipe(
    Flag.withDescription("Write the compiled local template artifact as JSON"),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription("Build local HTML and text templates into a reusable JSON artifact"),
  Command.withExamples([
    {
      command: "samva templates build --out dist/templates.json",
      description: "Compile local templates for another package or deployment step",
    },
    {
      command:
        "samva templates build --out dist/templates.json --asset-base https://cdn.example.com/email",
      description: "Resolve relative asset paths against the public URL",
    },
  ]),
  Command.withHandler(({ dir, out, json, assetBase }) =>
    Effect.gen(function* () {
      const dirValue = Option.getOrUndefined(dir);
      const built = yield* buildDir(dirValue, Option.getOrUndefined(assetBase));
      const problems = collectBuildProblems(built);
      if (!isSuccessfulBuild(built)) {
        const message =
          nothingToBuild(built, dirValue) ??
          `Template build failed (${problems.length} problem(s)).`;
        if (json) {
          return yield* new CliResultError({
            code: "template_build_failed",
            message,
            result: {
              action: "templates.build",
              ok: false,
              problems,
            },
            human: message,
          });
        }
        for (const line of formatFindings(problems)) {
          yield* Console.error(line);
        }
        return yield* new SamvaCliError({ message });
      }

      const target = resolve(out);
      const artifact = toTemplateBuildArtifact(built);
      yield* writeJsonFile(target, artifact);
      const result = {
        action: "templates.build",
        ok: true,
        compilerVersion: artifact.compilerVersion,
        files: built.files.length,
        out: target,
      };
      if (json) {
        yield* printJson(result);
      } else {
        yield* Console.log(
          `Built ${built.files.length} template file(s) with compiler ${artifact.compilerVersion} to ${target}`,
        );
      }
    }).pipe(json ? Effect.provideService(References.MinimumLogLevel, "None") : identity),
  ),
);

// ── remote lifecycle ───────────────────────────────────────────────────────

const sharedFilterFlag = Flag.Literals("shared", ["true", "false"]).pipe(
  Flag.withDescription(
    "Only templates shared with every namespace (true), or only unshared ones (false)",
  ),
  Flag.optional,
);

const listRemote = deriveOverride(
  "list",
  {
    cursor: Flag.String("cursor").pipe(
      Flag.withDescription("Resume after this nextCursor from a previous page"),
      Flag.optional,
    ),
    limit: Flag.Int("limit").pipe(Flag.withDescription("Items per page"), Flag.optional),
    namespace: namespaceFlag("list"),
    category: Flag.Literals("category", TEMPLATE_CATEGORY_VALUES).pipe(
      Flag.withDescription("Filter by template category"),
      Flag.optional,
    ),
    channel: Flag.Literals("channel", CHANNEL_VALUES).pipe(
      Flag.withDescription("Filter by channel"),
      Flag.optional,
    ),
    status: Flag.Literals("status", TEMPLATE_STATUS_VALUES).pipe(
      Flag.withDescription("Filter by template status"),
      Flag.optional,
    ),
    search: Flag.String("search").pipe(
      Flag.withDescription("Filter by a search term matched against template name and slug"),
      Flag.optional,
    ),
    projectId: Flag.String("project-id").pipe(
      Flag.withDescription("Filter by template project id"),
      Flag.optional,
    ),
    projectLifecycle: Flag.Literals(
      "project-lifecycle",
      TemplateProjectLifecycleFilter.literals,
    ).pipe(
      Flag.withDescription("Only templates in active projects, or only in archived ones"),
      Flag.optional,
    ),
    shared: sharedFilterFlag,
    all: Flag.Boolean("all").pipe(
      Flag.withDescription("Traverse every page (requires --jsonl)"),
      Flag.withDefault(false),
    ),
    json: jsonFlag,
  },
  {
    mapInput: ({
      cursor,
      limit,
      namespace,
      category,
      channel,
      status,
      search,
      projectId,
      projectLifecycle,
      shared,
    }) => ({
      cursor: Option.getOrUndefined(cursor),
      limit: Option.getOrUndefined(limit),
      ...namespaceField(namespace),
      category: Option.getOrUndefined(category),
      channel: Option.getOrUndefined(channel),
      status: Option.getOrUndefined(status),
      search: Option.getOrUndefined(search),
      projectId: Option.getOrUndefined(projectId),
      projectLifecycle: Option.getOrUndefined(projectLifecycle),
      ...Option.match(shared, {
        onNone: () => ({}),
        onSome: (value) => ({ shared: value === "true" }),
      }),
    }),
    call: (request) => Templates.list.page(request),
    failure: "Could not list templates",
    paginate: {
      withCursor: (request, cursor) => ({ ...request, cursor }),
      start: (request) => request.cursor,
    },
    render: (data) =>
      Effect.gen(function* () {
        for (const item of data.items)
          yield* printFields([
            ["ID", item.id],
            ["Name", item.name],
            ["Slug", item.slug],
            ["Status", item.status],
            ["Namespace", item.namespaceId ?? "organization"],
            ["Shared", item.shared ? "yes" : "no"],
          ]);
        if (data.nextCursor !== null) yield* printFields([["Next cursor", data.nextCursor]]);
      }),
  },
).pipe(
  Command.withDescription("List remote templates"),
  Command.withExamples([
    { command: "samva templates list --json" },
    { command: "samva templates list --shared true --json" },
  ]),
);

const getFlags = { id: templateIdArgument, json: jsonFlag };

const getRemote = Command.make("get", getFlags).pipe(
  Command.withDescription("Get a remote template"),
  Command.withExamples([{ command: "samva templates get $TEMPLATE_ID --json" }]),
  withContractRead(
    "templates.getById",
    "Could not get template",
    ({ id }: Command.Command.Config.Infer<typeof getFlags>) => ({ params: { id } }),
  ),
);

const createRemote = deriveOverride(
  "create",
  {
    data: Flag.String("data").pipe(Flag.withDescription("Complete template JSON payload")),
    namespace: namespaceFlag("create"),
    idempotencyKey: Flag.String("idempotency-key").pipe(
      Flag.withSchema(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(255))),
      Flag.withDescription("Stable retry key; generated per call when omitted"),
      Flag.optional,
    ),
    shared: Flag.Boolean("shared").pipe(
      Flag.withDescription(
        "Share the new organization-level project with every namespace; namespace-scoped keys read and send it but cannot change it. Exits 2 with a namespace, or when shared in --data is false",
      ),
      Flag.withDefault(false),
    ),
    dryRun: dryRunFlag,
    json: jsonFlag,
  },
  {
    prepare: ({ data, namespace, shared }) =>
      Effect.gen(function* () {
        const decoded = yield* decodePayload(data, "--data", Templates.CreatePayload);
        if (decoded.shareLinkSlug === undefined && decoded.name === undefined)
          return yield* new CliUsageError({
            code: "template_name_required",
            message:
              "Provide name for a named/gallery project, or only shareLinkSlug to copy a share link.",
          });
        if (
          decoded.shareLinkSlug !== undefined &&
          Object.keys(decoded).some((key) => key !== "shareLinkSlug")
        )
          return yield* new CliUsageError({
            code: "share_link_source_only",
            message: "Copy a share link with only shareLinkSlug in --data.",
          });
        if (shared && decoded.shared === false)
          return yield* new CliUsageError({
            code: "shared_conflict",
            message: "--shared and shared: false in --data disagree.",
          });
        if (shared && (Option.isSome(namespace) || decoded.namespaceId != null))
          return yield* new CliUsageError({
            code: "shared_namespace_conflict",
            message: "--shared shares an organization-level project; it cannot have a namespace.",
          });
        if (
          Option.isSome(namespace) &&
          decoded.namespaceId != null &&
          decoded.namespaceId !== namespace.value
        )
          return yield* new CliUsageError({
            code: "namespace_conflict",
            message: "--namespace and the namespaceId in --data name different namespaces.",
          });
        if (decoded.shareLinkSlug !== undefined && (shared || Option.isSome(namespace)))
          return yield* new CliUsageError({
            code: "share_link_source_only",
            message:
              "Copy a share link with only shareLinkSlug in --data; omit --namespace and --shared.",
          });
        return {
          ...decoded,
          ...namespaceField(namespace),
          ...(shared ? { shared: true } : {}),
        };
      }),
    call: (request, input) =>
      Templates.create(request, { idempotencyKey: Option.getOrUndefined(input.idempotencyKey) }),
    failure: "Could not create template",
    preview: {
      data: (request) => ({ dryRun: true, action: "templates.create", request }),
      render: (request) =>
        printFields([["Action", "templates.create"], ...objectRows(request, { explicit: true })]),
    },
    render: (result) => printFields(objectRows(result)),
  },
).pipe(
  Command.withDescription("Create a remote template, or copy a share link with only shareLinkSlug"),
  Command.withExamples([
    {
      command: `samva templates create --data '{"name":"Welcome","projectName":"welcome-email"}' --dry-run`,
    },
    {
      command: `samva templates create --data '{"shareLinkSlug":"for-context-dev"}' --json`,
      description: "Open this organization's copy of every email in a share link",
    },
  ]),
);

const updateRemote = deriveOverride(
  "update",
  {
    id: templateIdArgument,
    data: Flag.String("data").pipe(
      Flag.withDescription("JSON object of template fields to update"),
    ),
    shared: Flag.Literals("shared", ["true", "false"]).pipe(
      Flag.withDescription(
        "Share the template's organization-level project with every namespace (true) or stop sharing it (false); applies to every entry in the project. Exits 2 when shared in --data disagrees",
      ),
      Flag.optional,
    ),
    dryRun: dryRunFlag,
    json: jsonFlag,
  },
  {
    prepare: ({ id, data, shared }) =>
      Effect.gen(function* () {
        const parsed = yield* parseObject(data, "--data");
        const sharedValue = Option.map(shared, (value) => value === "true");
        if (
          Option.isSome(sharedValue) &&
          parsed.shared !== undefined &&
          parsed.shared !== sharedValue.value
        )
          return yield* new CliUsageError({
            code: "shared_conflict",
            message: "--shared and shared in --data disagree.",
          });
        const changes = Option.isSome(sharedValue)
          ? { ...parsed, shared: sharedValue.value }
          : parsed;
        const payload = yield* decodePayload(
          JSON.stringify({ data: changes }),
          "--data",
          Templates.UpdatePayload,
        );
        return { id, ...payload };
      }),
    call: (request) => Templates.update(request),
    failure: "Could not update template",
    preview: {
      data: (request, input) => {
        const { id: _id, ...payload } = request;
        return { dryRun: true, action: "templates.update", id: input.id, request: payload };
      },
      render: (request, input) => {
        const { id: _id, ...payload } = request;
        return printFields([
          ["Action", "templates.update"],
          ["Template", input.id],
          ...objectRows(payload, { explicit: true }),
        ]);
      },
    },
    render: (result) => printFields(objectRows(result)),
  },
).pipe(
  Command.withDescription("Update a remote template from JSON"),
  Command.withExamples([
    {
      command: `samva templates update $TEMPLATE_ID --data '{"name":"Welcome back"}' --dry-run`,
    },
  ]),
);

const deleteRemote = Command.make("delete", {
  id: templateIdArgument,
  dryRun: dryRunFlag,
  yes: yesFlag("Confirm permanent deletion"),
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Permanently delete a remote template and its publications; retain sent-message history and the project file",
  ),
  Command.withExamples([
    { command: "samva templates delete $TEMPLATE_ID --dry-run" },
    { command: "samva templates delete $TEMPLATE_ID --yes" },
  ]),
  Command.withHandler(({ id, dryRun, yes, json }) =>
    Effect.gen(function* () {
      if (!dryRun && !yes)
        return yield* new CliUsageError({
          code: "confirmation_required",
          message: "delete requires --yes. Preview with samva templates delete <id> --dry-run.",
        });
      const client = yield* getClientProvider;
      if (dryRun) {
        const template = yield* Templates.getById({ id }).pipe(
          client.provide,
          Effect.mapError((error) => toCliApiError("Could not read template", error)),
        );
        const summary = {
          id: template.id,
          name: template.name,
          slug: template.slug,
          projectId: template.projectId,
        };
        return yield* json
          ? printJson({ dryRun: true, action: "templates.delete", template: summary })
          : Console.log(
              `[dry-run] Would permanently delete template ${summary.name} (${summary.id}, ${summary.slug}) and its publications. Sent-message history and the project file remain.`,
            );
      }
      const result = yield* Templates.delete({ id }).pipe(
        client.provide,
        Effect.mapError((error) => toCliApiError("Could not delete template", error)),
      );
      if (json) return yield* printJson(result);
      yield* printFields([
        ["Template", id],
        ["Deleted", result.success],
      ]);
    }).pipe(json ? Effect.provideService(References.MinimumLogLevel, "None") : identity),
  ),
);

const deleteProject = Command.make("delete", {
  id: Argument.String("id").pipe(Argument.withDescription("Remote template project id")),
  dryRun: dryRunFlag,
  yes: yesFlag("Confirm permanent deletion of the project and every template in it"),
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Permanently delete a project, every template in it, its repository and workspace; an archived project must be restored first",
  ),
  Command.withExamples([
    { command: "samva templates projects delete $PROJECT_ID --dry-run" },
    { command: "samva templates projects delete $PROJECT_ID --yes" },
  ]),
  Command.withHandler(({ id, dryRun, yes, json }) =>
    Effect.gen(function* () {
      if (!dryRun && !yes)
        return yield* new CliUsageError({
          code: "confirmation_required",
          message:
            "projects delete requires --yes. Preview with samva templates projects delete <id> --dry-run.",
        });
      const client = yield* getClientProvider;
      if (dryRun) {
        const entries: { id: string; name: string; slug: string }[] = [];
        let cursor: string | undefined;
        for (;;) {
          const page = yield* Templates.list.page({ projectId: id, cursor, limit: 100 }).pipe(
            client.provide,
            Effect.mapError((error) => toCliApiError("Could not list project templates", error)),
          );
          entries.push(
            ...page.items.map((entry) => ({ id: entry.id, name: entry.name, slug: entry.slug })),
          );
          if (page.nextCursor === null) break;
          cursor = page.nextCursor;
        }
        if (json)
          return yield* printJson({
            dryRun: true,
            action: "templates.projects.delete",
            projectId: id,
            templates: entries,
          });
        yield* Console.log(
          `[dry-run] Would permanently delete project ${id}, its repository, workspace and these templates. Sent-message history remains.`,
        );
        for (const entry of entries)
          yield* Console.log(`  ${entry.name} (${entry.id}, ${entry.slug})`);
        if (entries.length === 0) yield* Console.log("  No visible template entries.");
        return;
      }
      const result = yield* Templates.deleteProject({ id }).pipe(
        client.provide,
        Effect.mapError((error) => toCliApiError("Could not delete project", error)),
      );
      if (json) return yield* printJson(result);
      yield* printFields([
        ["Project", id],
        ["Deleted", result.success],
      ]);
    }).pipe(json ? Effect.provideService(References.MinimumLogLevel, "None") : identity),
  ),
);
const projects = Command.make("projects").pipe(
  Command.withDescription("Manage remote template projects"),
  Command.withSubcommands([
    Projects.listProjects,
    Projects.getProject,
    Projects.projectHistory,
    Projects.previewProjectArchive,
    Projects.archiveProject,
    Projects.restoreProject,
    deleteProject,
  ]),
);

const exportCommand = Command.make("export", {
  dir: dirFlag,
  out: Flag.Directory("out").pipe(
    Flag.withDescription("Directory to write rendered fixtures, assets, and the catalog into"),
  ),
  assetBase: Flag.String("asset-base").pipe(
    Flag.withDescription(
      "Origin the exported assets will be served from; omit to point each exported page at the export's own assets directory",
    ),
    Flag.optional,
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Render every local template's examples to HTML, text, SMS, WhatsApp files, and assets",
  ),
  Command.withExamples([
    {
      command: "samva templates export --out dist/email",
      description:
        "Render fixtures for review, images resolving from the export's assets directory",
    },
  ]),
  Command.withHandler(
    Effect.fnUntraced(function* ({ dir, out, assetBase, json }) {
      const receipt = yield* exportProject({
        dir: Option.getOrUndefined(dir),
        out,
        assetBase: Option.getOrUndefined(assetBase),
      });
      const errors = receipt.diagnostics.filter((diagnostic) => diagnostic.severity === "error");
      const result = {
        action: "templates.export",
        ok: errors.length === 0,
        out: resolve(out),
        assetBase: receipt.assets.base,
        templates: receipt.templates.map((template) => ({
          id: template.id,
          entryPath: template.entryPath,
          fixtures: template.fixtures.map((fixture) => fixture.fixture),
        })),
        assets: receipt.assets.assets.length,
        diagnostics: receipt.diagnostics.map((diagnostic) =>
          reportDiagnostic(diagnostic, { file: "." }),
        ),
      };
      if (errors.length > 0) {
        const message = `Template export found ${errors.length} error(s).`;
        return yield* new CliResultError({
          code: "template_export_failed",
          message,
          result,
          human: message,
        });
      }
      if (json) return yield* printJson(result);
      yield* printFields([
        ["Out", result.out],
        ["Asset base", result.assetBase],
        ["Assets", result.assets],
        ...result.templates.map(
          (template) =>
            [
              "Template",
              `${template.id}  ${template.entryPath}  fixtures: ${template.fixtures.join(", ")}`,
            ] as const,
        ),
      ]);
      for (const line of formatFindings(result.diagnostics)) {
        yield* Console.error(line);
      }
    }),
  ),
);

export const templatesCommand = Command.make("templates").pipe(
  Command.withDescription("Create, author, check, and publish Git-backed template projects"),
  Command.withExamples([
    {
      command: 'samva templates init --name "Welcome email"',
      description: "Create and clone the canonical template project",
    },
    {
      command: "samva templates clone $TEMPLATE_ID --dir welcome-email",
      description: "Clone an existing project with its repository credential helper",
    },
    {
      command: 'samva templates from-brief "Welcome email for a coffee subscription"',
      description: "Create a project from the gallery design that fits a brief",
    },
    {
      command: "samva templates from-website example.com",
      description:
        "Create a project from a website and print the editor link that matches its brand",
    },
    {
      command: "samva templates dev",
      description: "Start the local visual editor for templates/ and emails/",
    },
    {
      command: "samva templates check",
      description: "Check local templates without writing files",
    },
    {
      command: "samva templates render templates/welcome/email.html --fixture standard",
      description: "Print one example's subject, preheader and plain-text body",
    },
    {
      command: "samva templates snapshot templates/welcome/email.html --fixture standard",
      description: "Screenshot one example at desktop and mobile widths, light and dark",
    },
    {
      command: "samva templates publish --commit HEAD",
      description: "Publish the current clean commit, then continue with ordinary Git",
    },
    {
      command: "samva templates export --out dist/email",
      description: "Render every template's examples to HTML, text, and assets",
    },
    {
      command: "samva templates types --out src/samva-templates.ts",
      description: "Generate typed inputs pinned to each template's current publication",
    },
  ]),
  Command.withSubcommands([
    clone,
    credential,
    init,
    add,
    move,
    publish,
    listRemote,
    getRemote,
    createRemote,
    updateRemote,
    deleteRemote,
    projects,
    shareLinkCommand,
    transferCommand,
    familiesCommand,
    suggestCommand,
    fromBriefCommand,
    fromWebsiteCommand,
    devCommand,
    check,
    renderCommand,
    snapshotCommand,
    build,
    exportCommand,
    typesCommand,
    workspaceCommand,
  ]),
);
