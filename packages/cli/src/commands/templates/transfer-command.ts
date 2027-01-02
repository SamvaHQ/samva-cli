import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Templates from "samva/effect/templates";

import { SamvaCliError, toCliApiError } from "../../errors";
import { deriveOverride } from "../../lib/derive/curated";
import { jsonFlag, printFields } from "../../lib/output";

type TemplateTransfer = Effect.Success<ReturnType<typeof Templates.getTransfer>>;
type TemplateTransferPreview = Effect.Success<ReturnType<typeof Templates.previewTransfer>>;

const idArgument = Argument.String("id").pipe(Argument.withDescription("Template id (tmpl_...)"));
const destinationFlags = {
  to: Flag.String("to").pipe(
    Flag.withDescription("The project to move it to (tproj_...)"),
    Flag.withMetavar("project-id"),
  ),
  entryPath: Flag.String("entry-path").pipe(
    Flag.withDescription("Where it goes in that project; omitted, it keeps its path"),
    Flag.optional,
  ),
};

const destination = ({
  id,
  to,
  entryPath,
}: {
  readonly id: string;
  readonly to: string;
  readonly entryPath: Option.Option<string>;
}) => ({
  id,
  targetProjectId: to,
  ...(Option.isSome(entryPath) ? { entryPath: entryPath.value } : {}),
});

const resumeCommand = (transfer: { readonly templateId: string; readonly id: string }) =>
  `samva templates transfer resume ${transfer.templateId} --transfer-id ${transfer.id}`;

const OUTCOMES: Record<TemplateTransfer["state"], string> = {
  staging: "Not moved yet. It is still in the source project.",
  moved: "Moved. The old files are still to be removed from the source project.",
  complete: "Moved.",
  reverting: "Not moved. The files added to the destination are still to be removed.",
  abandoned: "Not moved. It stays in the source project.",
};

const KEPT: Record<TemplateTransfer["keptFiles"][number]["reason"], string> = {
  shared: "another template reads it",
  changed: "it was edited after the move started",
  registered: "another template uses this path",
};

const renderTransfer = (transfer: TemplateTransfer) =>
  Effect.gen(function* () {
    yield* printFields([
      ["Transfer", transfer.id],
      ["Template", transfer.templateId],
      ["State", transfer.state],
      ["From", `${transfer.source.projectName} (${transfer.source.entryPath})`],
      ["To", `${transfer.target.projectName} (${transfer.target.entryPath})`],
    ]);
    yield* Console.log(OUTCOMES[transfer.state]);
    if (transfer.problem !== null) yield* Console.log(transfer.problem);
    for (const { path, reason } of transfer.keptFiles)
      yield* Console.log(`  Kept ${path}: ${KEPT[reason]}.`);
    if (transfer.state !== "complete" && transfer.state !== "abandoned")
      return yield* Console.log(`Finish it with:\n  ${resumeCommand(transfer)}`);
    if (transfer.sourceEmpty === true)
      yield* Console.log(
        `${transfer.source.projectName} has no templates left. Archive it, if you like:\n  samva templates projects archive-preview ${transfer.source.projectId}`,
      );
  });

const renderPreview = (preview: TemplateTransferPreview, start: string) =>
  Effect.gen(function* () {
    yield* printFields([
      ["Template", preview.templateName],
      ["From", `${preview.source.projectName} (${preview.source.entryPath})`],
      ["To", `${preview.target.projectName} (${preview.target.entryPath})`],
      [
        "Sends",
        preview.live === null
          ? "nothing, it was never published"
          : `${preview.live.publicationId}, before and after the move`,
      ],
      [
        "Examples that match",
        `${preview.examples.filter(({ matches }) => matches).length} of ${preview.examples.length}`,
      ],
    ]);
    if (preview.live !== null && !preview.live.matchesSaved)
      yield* Console.log(
        "The saved files differ from that version. The move takes the saved files.",
      );
    for (const file of preview.files)
      yield* Console.log(
        `  ${file.targetPath}: ${
          file.target === "added"
            ? "added to the destination"
            : file.target === "same"
              ? "already there"
              : "different there"
        }, ${file.source === "removed" ? "removed from" : "kept in"} the source`,
      );
    if (preview.sourceEmpty)
      yield* Console.log(`${preview.source.projectName} will have no templates left.`);
    if (preview.blockers.length > 0) {
      yield* Console.log("Before you can move it:");
      for (const { message, path } of preview.blockers)
        yield* Console.log(`  ${message}${path === null ? "" : ` (${path})`}`);
      return;
    }
    yield* Console.log(
      `Ready to move until ${preview.expiresAt}:\n  ${start} --preview-token ${preview.previewToken}`,
    );
  });

/**
 * The server may have moved the template even though no answer arrived, so every failure that is not
 * an answer about the request itself points at the record of the move.
 */
const lostAnswer = (prefix: string, error: unknown, id: string): SamvaCliError => {
  const failure = toCliApiError(prefix, error);
  if (failure.api !== undefined && failure.api.status < 500) return failure;
  const next = `The move may still have started. Run samva templates transfer get ${id} to see where it stands. Never start another first.`;
  return new SamvaCliError({
    message: failure.api === undefined ? `${failure.message}\n${next}` : failure.message,
    api: failure.api === undefined ? undefined : { ...failure.api, next },
    details: failure.details,
  });
};

const preview = deriveOverride(
  "preview",
  { id: idArgument, ...destinationFlags, json: jsonFlag },
  {
    mapInput: destination,
    call: (request) => Templates.previewTransfer(request),
    failure: "Could not preview the move",
    render: (result, _input, request) =>
      renderPreview(
        result,
        `samva templates transfer start ${request.id} --to ${request.targetProjectId}${
          request.entryPath === undefined ? "" : ` --entry-path ${request.entryPath}`
        }`,
      ),
  },
).pipe(
  Command.withDescription(
    "Show what moving an email to another project would do, and what stops it; changes nothing",
  ),
  Command.withExamples([
    { command: "samva templates transfer preview $TEMPLATE_ID --to $PROJECT_ID" },
    {
      command:
        "samva templates transfer preview $TEMPLATE_ID --to $PROJECT_ID --entry-path templates/receipt/email.html --json",
    },
  ]),
);

const start = deriveOverride(
  "start",
  {
    id: idArgument,
    ...destinationFlags,
    previewToken: Flag.String("preview-token").pipe(
      Flag.withDescription("The previewToken from `samva templates transfer preview`"),
    ),
    idempotencyKey: Flag.String("idempotency-key").pipe(
      Flag.withDescription("Reuse for the same move; omitted, one is generated"),
      Flag.optional,
    ),
    dryRun: Flag.Boolean("dry-run").pipe(
      Flag.withDescription("Print the request without sending it"),
      Flag.withDefault(false),
    ),
    json: jsonFlag,
  },
  {
    mapInput: ({ previewToken, ...input }) => ({ ...destination(input), previewToken }),
    call: (request, { idempotencyKey }) =>
      Templates.transfer(request, { idempotencyKey: Option.getOrUndefined(idempotencyKey) }),
    failure: (error, request) => lostAnswer("Could not move the template", error, request.id),
    preview: {
      data: (request, { idempotencyKey }) => ({
        dryRun: true,
        action: "templates.transfer.start",
        request: { ...request, idempotencyKey: Option.getOrUndefined(idempotencyKey) },
      }),
    },
    render: (transfer) => renderTransfer(transfer),
  },
).pipe(
  Command.withDescription(
    "Move an email to another project as previewed; it keeps its id, handle and versions, and nothing is published",
  ),
  Command.withExamples([
    {
      command:
        "samva templates transfer start $TEMPLATE_ID --to $PROJECT_ID --preview-token $PREVIEW_TOKEN",
    },
  ]),
);

const get = deriveOverride(
  "get",
  { id: idArgument, json: jsonFlag },
  {
    mapInput: ({ id }) => ({ id }),
    call: (request) => Templates.getTransfer(request),
    failure: "Could not read the move",
    render: (transfer) => renderTransfer(transfer),
  },
).pipe(
  Command.withDescription(
    "Show a template's last move between projects, such as after a lost answer",
  ),
  Command.withExamples([{ command: "samva templates transfer get $TEMPLATE_ID --json" }]),
);

const resume = deriveOverride(
  "resume",
  {
    id: idArgument,
    transferId: Flag.String("transfer-id").pipe(
      Flag.withDescription("The transfer's id from `samva templates transfer get` (ttrf_...)"),
    ),
    json: jsonFlag,
  },
  {
    mapInput: ({ id, transferId }) => ({ id, transferId }),
    call: (request) => Templates.resumeTransfer(request),
    failure: (error, request) => lostAnswer("Could not resume the move", error, request.id),
    render: (transfer) => renderTransfer(transfer),
  },
).pipe(
  Command.withDescription(
    "Finish an unfinished move, or undo it when a project changed before the email switched",
  ),
  Command.withExamples([
    {
      command: "samva templates transfer resume $TEMPLATE_ID --transfer-id $TRANSFER_ID --json",
    },
  ]),
);

export const transferCommand = Command.make("transfer").pipe(
  Command.withDescription("Move an email from one template project to another"),
  Command.withSubcommands([preview, start, get, resume]),
);
