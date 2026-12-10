import { DraftFilterInput, DraftFilterResponse } from "@samva/contracts/mailboxes/filters";
import { MailboxThreadId } from "@samva/core/shared/base";
import { Effect, Schema } from "effect";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";

import { CliUsageError, SamvaCliError } from "../errors";
import { deriveOverride } from "../lib/derive/curated";
import { stripMailControlCharacters } from "../lib/mailbox-output";
import { printFields } from "../lib/output";

const draft = deriveOverride(
  "draft",
  {
    threadIds: Flag.String("thread").pipe(
      Flag.withDescription(
        "Example thread ID from a mailbox you can read. Repeat for more examples.",
      ),
      Flag.withSchema(MailboxThreadId),
      Flag.atLeast(1),
    ),
    instruction: Argument.String("instruction").pipe(
      Argument.withDescription("Describe how to handle email like the examples"),
    ),
  },
  {
    prepare: (input) =>
      Schema.decodeUnknownEffect(DraftFilterInput)(input).pipe(
        Effect.mapBoth({
          onSuccess: (payload) => ({ payload }),
          onFailure: (error) =>
            new CliUsageError({ code: "invalid_operation_input", message: error.message }),
        }),
      ),
    connect: Effect.gen(function* () {
      const { derivedClient } = yield* Effect.promise(() => import("../lib/derive/client"));
      const call = yield* derivedClient(
        { group: "mailboxes", endpoint: "draftFilter", operationId: "mailboxes.draftFilter" },
        "Could not draft Mail filter",
      );
      return (request: { readonly payload: typeof DraftFilterInput.Type }) =>
        call(request).pipe(
          Effect.filterOrFail(
            Schema.is(DraftFilterResponse),
            () => new SamvaCliError({ message: "The API returned an invalid filter draft." }),
          ),
        );
    }),
    render: (result) => {
      const assumptions = result.assumptions.map(
        (assumption) => ["Assumption", stripMailControlCharacters(assumption)] as const,
      );
      if (result.kind === "question") {
        return printFields([
          ["Question", stripMailControlCharacters(result.question)],
          ...assumptions,
        ]);
      }
      const { candidateCount, matchCount, exceptedCount, sample } = result.preview;
      const proposedLabels = result.rule.then.flatMap((action) =>
        "proposedLabel" in action ? [stripMailControlCharacters(action.proposedLabel)] : [],
      );
      return printFields([
        ["Draft", stripMailControlCharacters(result.sentence)],
        ...assumptions,
        ["Preview matches", matchCount],
        ["Preview candidates", candidateCount],
        ["Preview kept by exception", exceptedCount],
        [
          "Preview sample",
          `${sample.filter(({ matches }) => matches).length} of ${sample.length} match`,
        ],
        ["Choose or create labels before saving", proposedLabels.join(", ")],
      ]);
    },
  },
).pipe(
  Command.withDescription("Draft and preview a Mail filter from examples without saving it"),
  Command.withExamples([
    {
      command:
        'samva mailboxes filters draft --thread thread_7q2xk9mvt4znw8rh "Label these AWS and skip the inbox"',
    },
  ]),
);

export const mailboxesFiltersCommand = Command.make("filters").pipe(
  Command.withDescription("Draft, preview, and manage your Mail filters"),
  Command.withSubcommands([draft]),
);
