import { resolve } from "node:path";

import { Digest } from "@samva/core/shared/digest";
import {
  isLegacyTemplateEntryPath,
  legacyTemplateEntryMessage,
  readTemplateEntry,
  TEMPLATE_ENTRY_ROOTS,
} from "@samva/core/templates/entry-path";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import { identity } from "effect/Function";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as Templates from "samva/effect/templates";

import { resolveExecutionSelection } from "../../config/store";
import {
  CliResultError,
  CliUsageError,
  formatApiError,
  SamvaCliError,
  toCliApiError,
} from "../../errors";
import { getAuthenticatedJson, getClientProvider } from "../../lib/client";
import { jsonFlag, printFields, printJson } from "../../lib/output";
import { readStdinUtf8 } from "../../lib/stdin";
import {
  ENTRY_EXAMPLE,
  localEntries,
  notAnEntryMessage,
  projectPath,
  refuseLegacyEntry,
} from "./local-entries";

const templateId = Argument.String("id").pipe(Argument.withDescription("Template id"));

const projectOrTemplateId = Argument.String("id").pipe(
  Argument.withDescription("Template project id (tproj_...) or the id of any template in it"),
);

export const runGit = (
  args: ReadonlyArray<string>,
  options: { readonly cwd?: string | undefined } = {},
) =>
  Effect.tryPromise({
    try: async () => {
      const child = Bun.spawn(["git", ...args], {
        ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      const [exitCode, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      if (exitCode !== 0) {
        return Promise.reject(
          new SamvaCliError({ message: stderr.trim() || `git ${args[0]} failed` }),
        );
      }
      return stdout.trim();
    },
    catch: (cause) =>
      Schema.is(SamvaCliError)(cause)
        ? cause
        : new SamvaCliError({
            message: `Git operation failed: ${cause instanceof Error ? cause.message : String(cause)}`,
          }),
  });

const shellWord = (value: string): string => `'${value.replaceAll("'", `'"'"'`)}'`;

/**
 * The words that start this running CLI again: the compiled executable itself, or the JavaScript
 * runtime with the script it is running. The Git helper runs these first so a repository keeps the
 * CLI that configured it, however many other `samva` binaries are on PATH.
 */
export const runningCliWords = (): ReadonlyArray<string> => {
  const entry = process.argv[1] ?? "";
  return entry.startsWith("/$bunfs/")
    ? [process.execPath]
    : [process.execPath, "--no-env-file", entry];
};

export const credentialHelperCommand = (
  cliArgs: ReadonlyArray<string>,
  running: ReadonlyArray<string> = runningCliWords(),
): string => {
  // Git appends `get`, `store`, or `erase` to a `!` helper's shell command.
  // End with a function invocation so that operation becomes `$1` instead of
  // invalid syntax after the final `fi`.
  const operation = '"$1"';
  const invoke = (words: ReadonlyArray<string>) =>
    [...words.map(shellWord), ...cliArgs.map(shellWord), operation].join(" ");
  // The running binary and the script it was started with must both still exist; otherwise
  // fall back to the CLI on PATH, then to the published selector.
  const runningExists = running
    .filter((word) => word.startsWith("/"))
    .map((path, index) => `[ ${index === 0 ? "-x" : "-e"} ${shellWord(path)} ]`)
    .join(" && ");
  // Let Bun resolve the selector from its shared cache, installing it when a
  // later Git operation outlives the CLI installation that configured the repo.
  // Keep installation chatter off stdout: Git expects only credential fields.
  const packageFallback = invoke(["bunx", "--bun", "--silent", "@samva/cli"]);
  // Git shows the helper's stderr but not its name, so a failure says which helper ran and how to fix it.
  const report =
    'printf \'samva: the Git credential helper for this repository failed (exit %s) running %s. Run samva login, or update the CLI, then retry.\\n\' "$status" "$bin" >&2';
  return [
    "!samva_credential() {",
    `if ${runningExists}; then bin=${shellWord(running[0] ?? "samva")}; ${invoke(running)};`,
    `elif command -v samva >/dev/null 2>&1; then bin=samva; ${invoke(["samva"])};`,
    `else bin=bunx; ${packageFallback}; fi;`,
    `status=$?; if [ "$status" -ne 0 ]; then ${report}; fi; return "$status"; };`,
    "samva_credential",
  ].join(" ");
};

const helperCommand = Effect.fn("Templates.helperCommand")(function* (
  id: string,
  scope: "read" | "write",
) {
  const selection = yield* resolveExecutionSelection;
  const cliArgs = [
    "--profile",
    selection.profile,
    "--api-url",
    selection.apiUrl,
    ...(selection.apiKey === undefined && selection.orgSlug !== undefined
      ? ["--org", selection.orgSlug]
      : []),
    "templates",
    "credential",
    id,
    "--scope",
    scope,
  ];
  return credentialHelperCommand(cliArgs);
});

// A clone records only its project. Each entry's template is resolved from the project's
// catalog by path, so one clone publishes every email in the project.
const configureClone = Effect.fn("Templates.configureClone")(function* (input: {
  readonly root: string;
  readonly templateId: string;
  readonly projectId: string;
}) {
  const helper = yield* helperCommand(input.templateId, "write");
  yield* runGit(["config", "--local", "credential.useHttpPath", "true"], { cwd: input.root });
  yield* runGit(["config", "--local", "credential.helper", ""], { cwd: input.root });
  yield* runGit(["config", "--local", "--add", "credential.helper", helper], {
    cwd: input.root,
  });
  yield* runGit(["config", "--local", "samva.projectId", input.projectId], { cwd: input.root });
});

type TemplateRecord = Effect.Success<ReturnType<typeof Templates.list.page>>["items"][number];

const PROJECT_PAGE_SIZE = 100;

/** Every template registered in one project, active or not, ordered by entry path. */
const listProjectTemplates = Effect.fn("Templates.listProjectTemplates")(function* (
  projectId: string,
) {
  const client = yield* getClientProvider;
  const templates: TemplateRecord[] = [];
  let cursor: string | undefined;
  for (;;) {
    const data = yield* Templates.list
      .page({
        projectId,
        cursor,
        limit: PROJECT_PAGE_SIZE,
      })
      .pipe(
        client.provide,
        Effect.mapError((error) => toCliApiError("Could not read the template project", error)),
      );
    templates.push(...data.items);
    if (data.nextCursor === null) break;
    cursor = data.nextCursor;
  }
  if (templates.length === 0) {
    return yield* new SamvaCliError({
      message: `Template project ${projectId} was not found or has no templates.`,
    });
  }
  return templates.sort((left, right) => left.entryPath.localeCompare(right.entryPath));
});

/** The template a project-level endpoint addresses; any one of the project's names it. */
export const firstProjectTemplate = Effect.fn("Templates.firstProjectTemplate")(function* (
  projectId: string,
) {
  const [first] = yield* listProjectTemplates(projectId);
  if (first === undefined)
    return yield* new SamvaCliError({
      message: `Template project ${projectId} was not found or has no templates.`,
    });
  return first;
});

const cloneProject = Effect.fn("Templates.cloneProject")(function* (input: {
  readonly id: string;
  readonly dir: string;
}) {
  const client = yield* getClientProvider;
  // A project id clones through any of its templates: the repository is the project's.
  const cloneTemplateId = input.id.startsWith("tproj_")
    ? (yield* firstProjectTemplate(input.id)).id
    : input.id;
  const [template, repository] = yield* Effect.all(
    [
      Templates.getById({ id: cloneTemplateId }).pipe(client.provide),
      Templates.getGitRepository({ id: cloneTemplateId }).pipe(client.provide),
    ],
    { concurrency: 2 },
  ).pipe(Effect.mapError((error) => toCliApiError("Could not resolve template project", error)));
  const root = resolve(input.dir);
  const helper = yield* helperCommand(template.id, "read");
  yield* runGit([
    "-c",
    "credential.helper=",
    "-c",
    `credential.helper=${helper}`,
    "-c",
    "credential.useHttpPath=true",
    "clone",
    "--branch",
    repository.defaultBranch,
    "--origin",
    "origin",
    "--",
    repository.remote,
    root,
  ]);
  yield* configureClone({
    root,
    templateId: template.id,
    projectId: template.projectId,
  });
  const commit = yield* runGit(["rev-parse", "HEAD"], { cwd: root });
  return {
    action: "templates.clone" as const,
    templateId: template.id,
    projectId: template.projectId,
    entryPath: template.entryPath,
    dir: root,
    remote: repository.remote,
    branch: repository.defaultBranch,
    commit,
  };
});

const warnLegacyEntry = (entryPath: string) =>
  isLegacyTemplateEntryPath(entryPath)
    ? Effect.logWarning(legacyTemplateEntryMessage(entryPath))
    : Effect.void;

export const clone = Command.make("clone", {
  id: projectOrTemplateId,
  dir: Flag.Directory("dir").pipe(Flag.withDescription("Destination directory"), Flag.optional),
  json: jsonFlag,
}).pipe(
  Command.withDescription("Clone a template project with ordinary Git"),
  Command.withExamples([
    {
      command: "samva templates clone $PROJECT_ID --dir account-email",
      description: "Clone a project and configure its repo-local Samva credential helper",
    },
    {
      command: "samva templates clone $TEMPLATE_ID",
      description: "Clone the project a template belongs to",
    },
  ]),
  Command.withHandler(({ id, dir, json }) =>
    Effect.gen(function* () {
      const result = yield* cloneProject({ id, dir: Option.getOrElse(dir, () => ".") });
      if (json) return yield* printJson(result);
      yield* printFields([
        ["Template", result.templateId],
        ["Project", result.projectId],
        ["Directory", result.dir],
        ["Branch", result.branch],
        ["Commit", result.commit],
      ]);
      yield* warnLegacyEntry(result.entryPath);
      yield* Effect.logInfo(`\nNext:\n  cd ${result.dir}\n  bun install --frozen-lockfile`);
    }).pipe(json ? Effect.provideService(References.MinimumLogLevel, "None") : identity),
  ),
);

const projectDirectory = (name: string): string => {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return slug || "samva-email";
};

const digest = async (value: string): Promise<string> => {
  const bytes = await Digest.sha256(new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
};

const StarterCatalog = Schema.Struct({
  items: Schema.Array(Schema.Struct({ id: Schema.String, channel: Schema.String })),
});

export const init = Command.make("init", {
  galleryTemplate: Flag.String("gallery-template").pipe(
    Flag.withDescription("Gallery template id to start from (see `samva templates suggest`)"),
    Flag.optional,
  ),
  name: Flag.String("name").pipe(Flag.withDescription("Template name")),
  projectName: Flag.String("project-name").pipe(
    Flag.withDescription("Template project name"),
    Flag.optional,
  ),
  slug: Flag.String("slug").pipe(Flag.withDescription("Template handle"), Flag.optional),
  dir: Flag.Directory("dir").pipe(
    Flag.withDescription("Destination directory (defaults to the template name)"),
    Flag.optional,
  ),
  idempotencyKey: Flag.String("idempotency-key").pipe(
    Flag.withDescription("Stable retry key for project creation"),
    Flag.optional,
  ),
  dryRun: Flag.Boolean("dry-run").pipe(
    Flag.withDescription("Show the project creation request without writing"),
    Flag.withDefault(false),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription("Create and clone a Samva email template project"),
  Command.withExamples([
    {
      command: 'samva templates init --name "Welcome email"',
      description: "Create a remote project and clone its canonical starter",
    },
    {
      command:
        'samva templates init --name "Product newsletter" --gallery-template product-newsletter',
      description: "Create a project from a gallery template",
    },
    {
      command:
        'samva templates init --name "Welcome email" --slug welcome --dir welcome-email --json',
      description: "Create deterministically for CI or a coding agent",
    },
  ]),
  Command.withHandler(
    ({ name, projectName, slug, dir, galleryTemplate, idempotencyKey, dryRun, json }) =>
      Effect.gen(function* () {
        const root = resolve(Option.getOrElse(dir, () => projectDirectory(name)));
        const key =
          Option.getOrUndefined(idempotencyKey) ??
          `cli:init:${(yield* Effect.promise(() => digest(`${name}\n${root}${Option.isSome(galleryTemplate) ? `\n${galleryTemplate.value}` : ""}`))).slice(0, 48)}`;
        const request = {
          name,
          projectName: Option.getOrUndefined(projectName),
          galleryTemplateId: Option.getOrUndefined(galleryTemplate),
          slug: Option.getOrUndefined(slug),
        };
        if (dryRun) {
          const result = {
            action: "templates.init",
            dryRun: true,
            dir: root,
            request,
            idempotencyKey: key,
          };
          if (json) return yield* printJson(result);
          return yield* printFields([
            ["Action", "Create and clone template project"],
            ["Directory", root],
            ["Name", request.name],
            ["Project", request.projectName ?? request.name],
            ["Slug", request.slug ?? "Generated by Samva"],
            ["Gallery template", request.galleryTemplateId ?? "Canonical email starter"],
            ["Idempotency key", key],
          ]);
        }
        if (request.galleryTemplateId !== undefined) {
          const response = yield* getAuthenticatedJson("/v1/starters/");
          const catalog = yield* Schema.decodeUnknownEffect(StarterCatalog)(response).pipe(
            Effect.mapError((error) => toCliApiError("Could not read the gallery catalog", error)),
          );
          const validIds = catalog.items
            .filter((item) => item.channel === "email")
            .map((item) => item.id);
          if (!validIds.includes(request.galleryTemplateId)) {
            return yield* new CliUsageError({
              code: "unknown_starter",
              message: `Unknown gallery template '${request.galleryTemplateId}'. Valid gallery template ids: ${validIds.join(", ") || "(none)"}.`,
            });
          }
        }
        const client = yield* getClientProvider;
        const created = yield* Templates.create(request, { idempotencyKey: key }).pipe(
          client.provide,
          Effect.mapError((error) => toCliApiError("Could not create template project", error)),
        );
        const result = yield* cloneProject({ id: created.id, dir: root });
        const payload = { ...result, action: "templates.init" as const };
        if (json) return yield* printJson(payload);
        yield* printFields([
          ["Template", payload.templateId],
          ["Project", payload.projectId],
          ["Gallery template", request.galleryTemplateId ?? "Canonical email starter"],
          ["Directory", payload.dir],
          ["Commit", payload.commit],
        ]);
        yield* warnLegacyEntry(payload.entryPath);
        yield* Effect.logInfo(`\nNext:\n  cd ${payload.dir}\n  bun install --frozen-lockfile`);
      }).pipe(json ? Effect.provideService(References.MinimumLogLevel, "None") : identity),
  ),
);

const credentialOperation = Argument.Literals("operation", ["get", "store", "erase"]).pipe(
  Argument.withDescription("Git credential-helper operation"),
);

export const credential = Command.make("credential", {
  id: templateId,
  operation: credentialOperation,
  scope: Flag.Literals("scope", ["read", "write"]).pipe(
    Flag.withDescription("Repository token scope"),
    Flag.withDefault("write"),
  ),
}).pipe(
  Command.unlisted,
  Command.withHandler(({ id, operation, scope }) =>
    Effect.gen(function* () {
      if (operation !== "get") return;
      const input = yield* readStdinUtf8;
      const fields = new Map(
        input
          .split(/\r?\n/)
          .filter((line) => line.length > 0)
          .map((line) => {
            const separator = line.indexOf("=");
            return separator > 0
              ? ([line.slice(0, separator), line.slice(separator + 1)] as const)
              : (["", ""] as const);
          }),
      );
      const protocol = fields.get("protocol");
      const host = fields.get("host");
      const path = fields.get("path");
      if (protocol !== "https" || !host || !path) {
        return yield* new SamvaCliError({
          message: "Git credential request must include an HTTPS host and repository path.",
        });
      }
      const client = yield* getClientProvider;
      const repository = yield* Templates.getGitRepository({ id }).pipe(client.provide);
      const remote = new URL(repository.remote);
      if (remote.host !== host || remote.pathname.replace(/^\//, "") !== path) {
        return yield* new SamvaCliError({
          message: "Git credential request does not match this template project repository.",
        });
      }
      const issued = yield* Templates.issueGitCredential({ id, scope }).pipe(client.provide);
      if (issued.remote !== repository.remote) {
        return yield* new SamvaCliError({ message: "Template repository changed during login." });
      }
      yield* Effect.sync(() =>
        process.stdout.write(
          [
            "protocol=https",
            `host=${host}`,
            `path=${path}`,
            `username=${issued.username}`,
            `password=${issued.password}`,
            "",
            "",
          ].join("\n"),
        ),
      );
    }),
  ),
);

export const gitConfig = (key: string) =>
  runGit(["config", "--local", "--get", key]).pipe(Effect.catch(() => Effect.void));

const projectIdFlag = Flag.String("project-id").pipe(
  Flag.withDescription("Template project id (defaults to the clone's samva.projectId)"),
  Flag.optional,
);

const resolveProjectId = Effect.fn("Templates.resolveProjectId")(function* (
  flag: Option.Option<string>,
) {
  const projectId = Option.getOrUndefined(flag) ?? (yield* gitConfig("samva.projectId"));
  if (!projectId) {
    return yield* new SamvaCliError({
      message:
        "Pass --project-id or run this inside a clone made by `samva templates init` or `samva templates clone`.",
    });
  }
  return projectId;
});

/** The folders a project keeps template entries in, `templates/` first. */
export const ENTRY_ROOTS = TEMPLATE_ENTRY_ROOTS;
const TEMPLATE_SLUG = /^(?=.{1,100}$)[a-z0-9]+(?:-[a-z0-9]+)*$/;

const entryPathArgument = (name: string, description: string) =>
  Argument.String(name).pipe(
    Argument.withDescription(description),
    Argument.filterMap(
      (value) => Option.fromUndefinedOr(readTemplateEntry(projectPath(value))),
      notAnEntryMessage,
    ),
  );

const smsNotRegistered = (path: string) =>
  new CliUsageError({
    code: "sms_not_registered",
    message: `${path} is not registered: Samva registers email.html and whatsapp.html messages. \`samva templates render ${path} --fixture standard\` previews it here.`,
  });

const humanize = (id: string): string => {
  const words = id.replace(/[-_.]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

export const add = Command.make("add", {
  entry: entryPathArgument("entry", `Entry file to register, such as ${ENTRY_EXAMPLE}`),
  name: Flag.String("name").pipe(
    Flag.withDescription("Template name (defaults from the entry's local id)"),
    Flag.optional,
  ),
  slug: Flag.String("slug").pipe(
    Flag.withDescription(
      "Template handle (defaults to the entry's local id: what sml.json pins, else the path)",
    ),
    Flag.optional,
  ),
  projectId: projectIdFlag,
  dryRun: Flag.Boolean("dry-run").pipe(
    Flag.withDescription("Show the registration request without writing"),
    Flag.withDefault(false),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Register another email or WhatsApp entry in a template project; each language is registered separately",
  ),
  Command.withExamples([
    {
      command: "samva templates add templates/reset/email.html",
      description: "Register a local entry under its local id, reset-email",
    },
    {
      command:
        'samva templates add templates/reset/email.html --slug password-reset --name "Password reset"',
      description: "Override the handle and name",
    },
  ]),
  Command.withHandler(({ entry, name, slug, projectId, dryRun, json }) =>
    Effect.gen(function* () {
      const project = yield* resolveProjectId(projectId);
      const channel = entry.channel;
      if (channel === "sms") return yield* smsNotRegistered(entry.path);
      const id = (yield* localEntries(entry)).get(entry.path)?.id ?? entry.id;
      const explicitSlug = Option.getOrUndefined(slug);
      const resolvedSlug = explicitSlug ?? id;
      if (!TEMPLATE_SLUG.test(resolvedSlug)) {
        return yield* new SamvaCliError({
          message: `${JSON.stringify(resolvedSlug)} is not a valid handle (lowercase kebab-case). Pass --slug.`,
        });
      }
      const request = {
        projectId: project,
        entryPath: entry.path,
        name: Option.getOrUndefined(name) ?? humanize(id),
        slug: resolvedSlug,
        channel,
      };
      if (dryRun) {
        const result = { action: "templates.add", dryRun: true, request };
        if (json) return yield* printJson(result);
        return yield* printFields([
          ["Action", "Register template entry"],
          ["Project", request.projectId],
          ["Entry", request.entryPath],
          ["Name", request.name],
          ["Handle", request.slug],
        ]);
      }
      const client = yield* getClientProvider;
      const { projectId: templateProjectId, ...entryRequest } = request;
      const added = yield* Templates.addEntry({ id: templateProjectId, ...entryRequest }).pipe(
        client.provide,
        Effect.mapError((error) =>
          toCliApiError(
            `Could not register ${entry.path}${explicitSlug === undefined ? " (pass --slug if the handle is taken)" : ""}`,
            error,
          ),
        ),
      );
      if (json) return yield* printJson(added);
      yield* printFields([
        ["Template", added.id],
        ["Entry", added.entryPath],
        ["Handle", added.slug],
        ["Name", added.name],
      ]);
    }).pipe(json ? Effect.provideService(References.MinimumLogLevel, "None") : identity),
  ),
);

const findEntry = (templates: ReadonlyArray<TemplateRecord>, reference: string) =>
  templates.find(({ id, entryPath }) => id === reference || entryPath === reference);

export const move = Command.make("move", {
  from: Argument.String("from").pipe(Argument.withDescription("Current entry path or template id")),
  to: entryPathArgument("to", "New entry path"),
  projectId: projectIdFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Point a template at another entry file of the same channel"),
  Command.withExamples([
    {
      command: "samva templates move templates/reset.tsx templates/reset/email.html",
      description: "Point a converted TSX template at its HTML; id, handle, and history are kept",
    },
    {
      command: "samva templates move templates/reset/email.html templates/account/reset/email.html",
      description: "Keep the template's id, handle, and publications after `git mv`",
    },
  ]),
  Command.withHandler(({ from, to, projectId, json }) =>
    Effect.gen(function* () {
      const project = yield* resolveProjectId(projectId);
      const reference = projectPath(from);
      const template = findEntry(yield* listProjectTemplates(project), reference);
      if (template === undefined) {
        return yield* new SamvaCliError({
          message: `${from} is not a template in project ${project}.`,
        });
      }
      if (to.channel === "sms") return yield* smsNotRegistered(to.path);
      if (template.channel !== to.channel) {
        return yield* new CliUsageError({
          code: "channel_mismatch",
          message: `${template.slug} is ${template.channel === "email" ? "an email" : "a WhatsApp"} template, and ${to.path} is ${to.channel === "email" ? "an email" : "a WhatsApp"} message. Move it to ${template.channel === "email" ? "an email.html" : "a whatsapp.html"} file.`,
        });
      }
      const client = yield* getClientProvider;
      const moved = yield* Templates.update({ id: template.id, data: { entryPath: to.path } }).pipe(
        client.provide,
        Effect.mapError((error) => toCliApiError("Could not move template entry", error)),
      );
      const converted = isLegacyTemplateEntryPath(template.entryPath);
      const local = converted
        ? (yield* localEntries(to).pipe(
            Effect.catchTag("SamvaCliError", () => Effect.undefined),
          ))?.get(to.path)
        : undefined;
      // The handle is only a guess at the id the TSX source declared, so a pinned id stands.
      const idWarning =
        local === undefined || local.pinned || local.id === moved.slug
          ? undefined
          : `If the previous local id was ${moved.slug}, keep it by adding ${JSON.stringify(to.path)}: ${JSON.stringify(moved.slug)} under "ids" in sml.json.`;
      if (json)
        return yield* printJson(
          idWarning === undefined ? moved : { ...moved, warnings: [idWarning] },
        );
      yield* printFields([
        ["Template", moved.id],
        ["Handle", moved.slug],
        ["Entry", moved.entryPath],
      ]);
      if (!converted) {
        return yield* Effect.logInfo(
          `\nPublish fails until a pushed commit has ${to.path}; move the file with \`git mv\` if you have not.`,
        );
      }
      yield* Effect.logInfo(`\nPublish fails until a pushed commit has ${to.path}.`);
      // A warning, so a script or agent without a terminal sees it too.
      if (idWarning !== undefined) yield* Effect.logWarning(idWarning);
    }).pipe(json ? Effect.provideService(References.MinimumLogLevel, "None") : identity),
  ),
);

/** Email and WhatsApp entries at `commit` that no template is registered to. */
const unregisteredEntries = Effect.fn("Templates.unregisteredEntries")(function* (
  commit: string,
  templates: ReadonlyArray<TemplateRecord>,
) {
  const tracked = yield* runGit([
    "ls-tree",
    "-r",
    "-z",
    "--name-only",
    commit,
    "--",
    ...ENTRY_ROOTS,
  ]);
  const registered = new Set<string>(templates.map(({ entryPath }) => entryPath));
  return tracked.split("\0").filter((path) => {
    const entry = readTemplateEntry(path);
    return entry !== undefined && entry.channel !== "sms" && !registered.has(path);
  });
});

const publishTargets = Effect.fn("Templates.publishTargets")(function* (input: {
  readonly all: boolean;
  readonly reference: string | undefined;
  readonly project: string;
  readonly templates: ReadonlyArray<TemplateRecord>;
}) {
  if (input.all) return input.templates;
  if (input.reference !== undefined) {
    const template = findEntry(input.templates, input.reference);
    if (template !== undefined) return [template];
    yield* refuseLegacyEntry(input.reference);
    if (readTemplateEntry(input.reference)?.channel === "sms")
      return yield* smsNotRegistered(input.reference);
    return yield* new SamvaCliError({
      message: `${input.reference} is not a template in project ${input.project}. Register it with \`samva templates add ${input.reference}\`.`,
    });
  }
  if (input.templates.length === 1) return input.templates;
  return yield* new SamvaCliError({
    message: `Project ${input.project} has ${input.templates.length} templates. Pass an entry path or --all.`,
  });
});

/** The workspace revision a publish is fenced to, once the commit is known to be pushed. */
const publishRevision = Effect.fn("Templates.publishRevision")(function* (
  id: string,
  commitSha: string,
) {
  const client = yield* getClientProvider;
  const [repository, workspace] = yield* Effect.all(
    [
      Templates.getGitRepository({ id }).pipe(client.provide),
      Templates.openWorkspace({ id }).pipe(client.provide),
    ],
    { concurrency: 2 },
  ).pipe(Effect.mapError((error) => toCliApiError("Could not open the template project", error)));
  yield* runGit([
    "merge-base",
    "--is-ancestor",
    commitSha,
    `refs/remotes/origin/${repository.defaultBranch}`,
  ]).pipe(
    Effect.mapError(
      () =>
        new SamvaCliError({
          message: `Commit ${commitSha} is not on origin/${repository.defaultBranch}. Push it to the template project's default branch before publishing.`,
        }),
    ),
  );
  return workspace.workspace.revision;
});

export const publish = Command.make("publish", {
  entry: Argument.String("entry").pipe(
    Argument.withDescription("Entry path or template id to publish"),
    Argument.optional,
  ),
  all: Flag.Boolean("all").pipe(
    Flag.withDescription(
      "Publish every template in the project at one commit; exits 1 when any entry did not publish",
    ),
    Flag.withDefault(false),
  ),
  commit: Flag.String("commit").pipe(
    Flag.withDescription("Exact commit or Git revision to publish"),
    Flag.withDefault("HEAD"),
  ),
  projectId: projectIdFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Publish template entries at an exact clean, pushed commit"),
  Command.withExamples([
    {
      command: "samva templates publish templates/reset/email.html",
      description: "Publish one entry at the current commit",
    },
    {
      command: "samva templates publish --all --json",
      description: "Publish every active entry in the project at the current commit",
    },
  ]),
  Command.withHandler(({ entry, all, commit, projectId, json }) =>
    Effect.gen(function* () {
      const reference = Option.getOrUndefined(Option.map(entry, projectPath));
      if (all && reference !== undefined) {
        return yield* new CliUsageError({
          code: "publish_target_conflict",
          message: "Pass an entry or --all, not both.",
        });
      }
      const status = yield* runGit(["status", "--porcelain"]);
      if (status.length > 0) {
        return yield* new SamvaCliError({
          message: "Commit or discard every local change before publishing.",
        });
      }
      const project = yield* resolveProjectId(projectId);
      const commitSha = yield* runGit(["rev-parse", `${commit}^{commit}`]);
      yield* runGit(["fetch", "--quiet", "origin"]);
      const templates = yield* listProjectTemplates(project);
      const targets = yield* publishTargets({ all, reference, project, templates });
      const first = targets.find((template) => !isLegacyTemplateEntryPath(template.entryPath));
      const revision =
        first === undefined ? undefined : yield* publishRevision(first.id, commitSha);
      const client = yield* getClientProvider;
      // Each entry is a separate SDK call with its own key, reused across retries.
      const results = yield* Effect.forEach(
        targets,
        (template) => {
          const identified = {
            templateId: template.id,
            slug: template.slug,
            entryPath: template.entryPath,
          };
          if (revision === undefined || isLegacyTemplateEntryPath(template.entryPath)) {
            // No publish takes a .tsx path, so what to do about it is said here.
            return runGit(["cat-file", "-e", `${commitSha}:${template.entryPath}`]).pipe(
              Effect.match({
                onSuccess: () => legacyTemplateEntryMessage(template.entryPath),
                onFailure: () =>
                  `This template is still registered as ${template.entryPath}, which commit ${commitSha} does not have. Point it at the HTML file that replaced it with \`samva templates move ${template.entryPath} <new file>\`, then publish.`,
              }),
              Effect.map((error) => ({ ...identified, ok: false as const, error })),
            );
          }
          return Templates.publish({
            id: template.id,
            projectId: project,
            commitSha,
            entryPath: template.entryPath,
            expectedWorkspaceRevision: revision,
          }).pipe(
            client.provide,
            Effect.match({
              onSuccess: (publication) => ({
                ...identified,
                ok: true as const,
                publicationId: publication.id,
                status: publication.status,
              }),
              onFailure: (error) => ({
                ...identified,
                ok: false as const,
                error: formatApiError("Could not publish", error),
              }),
            }),
          );
        },
        { concurrency: 1 },
      );
      const unregistered = all ? yield* unregisteredEntries(commitSha, templates) : [];
      const result = {
        action: "templates.publish",
        commitSha,
        publications: results,
        unregistered,
      };
      const lines = [
        ...results.map((item) =>
          item.ok
            ? `published     ${item.entryPath}  ${item.slug}  ${item.publicationId}`
            : `failed        ${item.entryPath}  ${item.slug}  ${item.error}`,
        ),
        ...unregistered.map(
          (path) => `unregistered  ${path}  (samva templates add ${path} to publish it)`,
        ),
      ];
      const failed = results.filter(({ ok }) => !ok).length;
      if (failed > 0) {
        return yield* new CliResultError({
          code: "template_publish_failed",
          message: `${failed} of ${results.length} entries did not publish at ${commitSha}.`,
          result,
          human: lines.join("\n"),
        });
      }
      if (json) return yield* printJson(result);
      yield* Console.log(`Commit ${commitSha}\n${lines.join("\n")}`);
    }).pipe(json ? Effect.provideService(References.MinimumLogLevel, "None") : identity),
  ),
);
