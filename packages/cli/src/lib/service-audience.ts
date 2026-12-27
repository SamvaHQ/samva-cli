import {
  SERVICE_AUDIENCE_MAX_RECIPIENTS,
  ServiceAudience,
} from "@samva/core/campaigns/service-audience";
import * as Flag from "effect/cli/Flag";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { CliUsageError } from "../errors";
import { readStdinUtf8 } from "./stdin";

const Recipients = Schema.fromJsonString(Schema.Array(ServiceAudience.ServiceRecipient));

export const serviceRevisionFlag = Flag.String("service-revision").pipe(
  Flag.withDescription(
    "Send a service announcement instead of a topic campaign, and name its revision; needs --recipients",
  ),
  Flag.optional,
);

export const recipientsFlag = Flag.String("recipients").pipe(
  Flag.withDescription(
    `JSON file of a service announcement's recipients, or - for stdin: [{"reference":"acct_1","email":"a@example.com"}], up to ${SERVICE_AUDIENCE_MAX_RECIPIENTS.toLocaleString("en-US")}. Each may also carry "name", "externalId", "profile" and "metadata"`,
  ),
  Flag.optional,
);

/** Reads the recipients a service announcement names. Errors name the file, never an address. */
const readRecipients = Effect.fn("readServiceRecipients")(function* (source: string) {
  const text =
    source === "-"
      ? yield* readStdinUtf8
      : yield* (yield* FileSystem.FileSystem).readFileString(source).pipe(
          Effect.mapError(
            () =>
              new CliUsageError({
                code: "recipients_unreadable",
                message: `Could not read --recipients from ${source}.`,
              }),
          ),
        );
  return yield* Schema.decodeEffect(Recipients)(text).pipe(
    Effect.mapError(
      () =>
        new CliUsageError({
          code: "recipients_invalid",
          message:
            '--recipients must be a JSON array of {"reference", "email"} objects, each optionally with "name", "externalId", "profile" and "metadata". A reference is 1 to 128 letters, digits, ".", "_", ":" or "-".',
        }),
    ),
  );
});

/** The audience `campaigns create` names: one topic, or one service announcement's recipients. */
export const resolveServiceAudience = Effect.fn("resolveServiceAudience")(function* (input: {
  readonly topicId: Option.Option<string>;
  readonly revision: Option.Option<string>;
  readonly recipients: Option.Option<string>;
  /** Whether a flag that only narrows a topic audience was given. */
  readonly narrowed: boolean;
}) {
  if (Option.isNone(input.revision) && Option.isNone(input.recipients)) return undefined;
  if (Option.isNone(input.revision) || Option.isNone(input.recipients))
    return yield* new CliUsageError({
      code: "service_audience_incomplete",
      message: "Pass --service-revision and --recipients together.",
    });
  if (Option.isSome(input.topicId) || input.narrowed)
    return yield* new CliUsageError({
      code: "mixed_audience",
      message:
        "A service announcement has no topic. Omit --topic-id, --include-tags, --exclude-tags and --contact-ids.",
    });
  return {
    kind: "service" as const,
    revision: input.revision.value,
    recipients: yield* readRecipients(input.recipients.value),
  };
});
