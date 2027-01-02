import { TemplateProjectLifecycleFilter } from "@samva/core/templates/project";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Templates from "samva/effect/templates";

import { deriveOverride } from "../../lib/derive/curated";
import { namespaceField, namespaceFlag, placementLabel } from "../../lib/namespace";
import { jsonFlag, printFields } from "../../lib/output";

type TemplateProject = Effect.Success<
  ReturnType<typeof Templates.listProjects.page>
>["items"][number];

const idArgument = Argument.String("id").pipe(
  Argument.withDescription("Template project id (tproj_...)"),
);
const expectedVersionFlag = Flag.Int("expected-version").pipe(
  Flag.withDescription("The lifecycleVersion you read with `samva templates projects get`"),
  Flag.withSchema(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
);
const dryRunFlag = Flag.Boolean("dry-run").pipe(
  Flag.withDescription("Print the request without sending it"),
  Flag.withDefault(false),
);

const renderProject = (project: TemplateProject) =>
  printFields([
    ["ID", project.id],
    ["Name", project.name],
    ["State", project.lifecycle],
    ["Lifecycle version", project.lifecycleVersion],
    ["Templates", project.templateCount],
    ["Placement", placementLabel(project.namespaceId)],
    ["Shared", project.shared ? "yes" : "no"],
  ]);

const count = (amount: number, noun: string) => `${amount} ${noun}${amount === 1 ? "" : "s"}`;

export const listProjects = deriveOverride(
  "list",
  {
    lifecycle: Flag.Literals("lifecycle", TemplateProjectLifecycleFilter.literals).pipe(
      Flag.withDescription("Only active projects, or only archived ones"),
      Flag.optional,
    ),
    search: Flag.String("search").pipe(
      Flag.withDescription("Filter by a search term matched against the project name"),
      Flag.optional,
    ),
    namespace: namespaceFlag("list"),
    cursor: Flag.String("cursor").pipe(
      Flag.withDescription("Resume after this nextCursor from a previous page"),
      Flag.optional,
    ),
    limit: Flag.Int("limit").pipe(Flag.withDescription("Items per page"), Flag.optional),
    all: Flag.Boolean("all").pipe(
      Flag.withDescription("Traverse every page (requires --jsonl)"),
      Flag.withDefault(false),
    ),
    json: jsonFlag,
  },
  {
    mapInput: ({ lifecycle, search, namespace, cursor, limit }) => ({
      lifecycle: Option.getOrUndefined(lifecycle),
      search: Option.getOrUndefined(search),
      ...namespaceField(namespace),
      cursor: Option.getOrUndefined(cursor),
      limit: Option.getOrUndefined(limit),
    }),
    call: (request) => Templates.listProjects.page(request),
    failure: "Could not list template projects",
    paginate: {
      withCursor: (request, cursor) => ({ ...request, cursor }),
      start: (request) => request.cursor,
    },
    render: (data) =>
      Effect.gen(function* () {
        for (const project of data.items) yield* renderProject(project);
        if (data.nextCursor !== null) yield* printFields([["Next cursor", data.nextCursor]]);
      }),
  },
).pipe(
  Command.withDescription("List template projects, including those that hold no templates"),
  Command.withExamples([
    { command: "samva templates projects list --json" },
    { command: "samva templates projects list --lifecycle archived --json" },
  ]),
);

export const getProject = deriveOverride(
  "get",
  { id: idArgument, json: jsonFlag },
  {
    mapInput: ({ id }) => ({ id }),
    call: (request) => Templates.getProject(request),
    failure: "Could not read the template project",
    render: (project) => renderProject(project),
  },
).pipe(
  Command.withDescription("Get a template project and whether it is active or archived"),
  Command.withExamples([{ command: "samva templates projects get $PROJECT_ID --json" }]),
);

export const projectHistory = deriveOverride(
  "history",
  {
    id: idArgument,
    limit: Flag.Int("limit").pipe(Flag.withDescription("Commits to return"), Flag.optional),
    json: jsonFlag,
  },
  {
    mapInput: ({ id, limit }) => ({ id, limit: Option.getOrUndefined(limit) }),
    call: (request) => Templates.projectHistory(request),
    failure: "Could not read the project's commits",
  },
).pipe(
  Command.withDescription("List a project's recent commits, archived or not, without opening it"),
  Command.withExamples([{ command: "samva templates projects history $PROJECT_ID --json" }]),
);

export const previewProjectArchive = deriveOverride(
  "archive-preview",
  { id: idArgument, json: jsonFlag },
  {
    mapInput: ({ id }) => ({ id }),
    call: (request) => Templates.previewProjectArchive(request),
    failure: "Could not preview the archive",
    render: (preview) =>
      Effect.gen(function* () {
        yield* renderProject(preview.project);
        for (const template of preview.templates)
          yield* Console.log(
            `  ${template.name} (${template.slug}): ${
              template.publicationId === null
                ? "never published"
                : `keeps sending ${template.publicationId}`
            }${
              template.uses.length === 0
                ? ""
                : `, used in ${template.moreUses ? "more than " : ""}${count(template.uses.length, "place")}`
            }`,
          );
        if (preview.moreTemplates) yield* Console.log("  More templates are not listed here.");
        if (preview.blockers.length === 0) return yield* Console.log("Ready to archive.");
        yield* Console.log("Before you can archive it:");
        for (const blocker of preview.blockers) yield* Console.log(`  ${blocker.message}`);
      }),
  },
).pipe(
  Command.withDescription(
    "Show what stops a project from being archived, the version each template keeps sending, and what uses it",
  ),
  Command.withExamples([{ command: "samva templates projects archive-preview $PROJECT_ID" }]),
);

const lifecycleFlags = {
  id: idArgument,
  expectedVersion: expectedVersionFlag,
  dryRun: dryRunFlag,
  json: jsonFlag,
};

export const archiveProject = deriveOverride("archive", lifecycleFlags, {
  mapInput: ({ id, expectedVersion }) => ({ id, expectedVersion }),
  call: (request) => Templates.archiveProject(request),
  failure: "Could not archive the project",
  preview: {
    data: (request) => ({ dryRun: true, action: "templates.projects.archive", request }),
  },
  render: (result, _input, request) =>
    Effect.gen(function* () {
      yield* renderProject(result.project);
      if (result.retryAt !== null)
        yield* Console.log(
          `The project is closed to changes. A Git credential may still work, so run this again after ${new Date(result.retryAt).toISOString()} to finish:\n  samva templates projects archive ${request.id} --expected-version ${request.expectedVersion}`,
        );
    }),
}).pipe(
  Command.withDescription(
    "Archive a project: its published templates keep sending, and nothing in it can change until it is restored",
  ),
  Command.withExamples([
    { command: "samva templates projects archive $PROJECT_ID --expected-version 0" },
  ]),
);

export const restoreProject = deriveOverride("restore", lifecycleFlags, {
  mapInput: ({ id, expectedVersion }) => ({ id, expectedVersion }),
  call: (request) => Templates.restoreProject(request),
  failure: "Could not restore the project",
  preview: {
    data: (request) => ({ dryRun: true, action: "templates.projects.restore", request }),
  },
  render: (project) => renderProject(project),
}).pipe(
  Command.withDescription(
    "Restore an archived project so it can be changed again; nothing is published and old credentials stay revoked",
  ),
  Command.withExamples([
    { command: "samva templates projects restore $PROJECT_ID --expected-version 1" },
  ]),
);
