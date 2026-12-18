import { formatMailLink } from "@samva/core/mailboxes/link";
import { Console, Effect, Option } from "effect";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";

import type { ExecutionContext } from "../config/store";
import { CliUsageError, SamvaCliError } from "../errors";
import { getAuthenticatedJsonForContext } from "../lib/client";
import {
  mailExecutionContext,
  mailOrganization,
  mailReferenceArguments,
  mailOrigins,
  parseMailReference,
  type MailReference,
} from "../lib/mail-reference";
import { mailboxApiError } from "../lib/mailbox-errors";
import { printConversation, printMessage, stripMailControlCharacters } from "../lib/mailbox-output";
import { decodeMessage, decodeThreadMessagePage } from "../lib/mailbox-wire";
import { openBrowser } from "../lib/oauth";
import { jsonFlag, printFields, printJson } from "../lib/output";
import { NoInput, Quiet } from "../lib/runtime";

const readThreadContent = Effect.fnUntraced(function* (
  context: ExecutionContext,
  reference: Extract<MailReference, { threadId: string }>,
  all: boolean,
) {
  const path = `/v1/mailboxes/${reference.mailboxId}/threads/${reference.threadId}/content`;
  const items: Array<unknown> = [];
  const cursors = new Set<string>();
  let cursor: string | null = null;
  for (;;) {
    const raw: unknown = yield* getAuthenticatedJsonForContext(
      context,
      cursor === null ? path : `${path}?${new URLSearchParams({ cursor })}`,
    ).pipe(Effect.mapError((error) => mailboxApiError("Could not read thread", error)));
    const page = yield* decodeThreadMessagePage(raw);
    for (const item of page.items) items.push(item);
    cursor = page.nextCursor;
    if (!all || cursor === null) return { items, nextCursor: cursor };
    if (cursors.has(cursor))
      return yield* new SamvaCliError({ message: "The API repeated a thread page cursor." });
    cursors.add(cursor);
  }
});

export const mailboxesReadCommand = Command.make("read", {
  ...mailReferenceArguments,
  all: Flag.Boolean("all").pipe(
    Flag.withDescription("Read every page in JSON output"),
    Flag.withDefault(false),
  ),
  web: Flag.Boolean("web").pipe(
    Flag.withDescription("Open the result in Samva Mail"),
    Flag.withDefault(false),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription("Read a mailbox thread or message by link or IDs"),
  Command.withExamples([
    {
      command:
        "samva mailboxes read 'https://mail.samva.dev/my-org/mbx_1234567890123456?thread=thread_1234567890123456'",
    },
    { command: "samva mailboxes read mbx_1234567890123456 msg_1234567890123456 --json" },
    {
      command: "samva mailboxes read mbx_1234567890123456 thread_1234567890123456 --json --all",
    },
  ]),
  Command.withHandler(
    Effect.fnUntraced(function* ({ linkOrMailbox, resourceId, all, web, json }) {
      const origins = yield* mailOrigins;
      const reference = yield* parseMailReference(
        linkOrMailbox,
        Option.getOrUndefined(resourceId),
        origins,
      );
      if (all && reference.threadId === undefined)
        return yield* new CliUsageError({
          code: "read_all_requires_thread",
          message: "--all requires a thread link or thread ID.",
        });
      const context = yield* mailExecutionContext(reference);
      const noInput = yield* NoInput;
      const quiet = yield* Quiet;

      if (reference.threadId !== undefined) {
        const page = yield* readThreadContent(context, reference, all || !json);
        const orgSlug = yield* mailOrganization(context);
        const url = formatMailLink(origins.mail, { ...reference, orgSlug });
        if (web && !noInput) yield* openBrowser(url);
        if (json) return yield* printJson({ ...page, url });
        if (quiet) return;
        const messages = yield* Effect.forEach(page.items, decodeMessage, { concurrency: 1 });
        return yield* printConversation(messages, url, !noInput);
      }

      const raw = yield* getAuthenticatedJsonForContext(
        context,
        `/v1/mailboxes/${reference.mailboxId}/messages/${reference.messageId}`,
      ).pipe(Effect.mapError((error) => mailboxApiError("Could not read message", error)));
      const message = yield* decodeMessage(raw);
      const orgSlug = yield* mailOrganization(context);
      const url = formatMailLink(origins.mail, {
        orgSlug,
        mailboxId: reference.mailboxId,
        threadId: message.threadId,
      });
      if (web && !noInput) yield* openBrowser(url);
      if (json) return yield* printJson(Object.assign({}, raw, { url }));
      if (quiet) return;
      const terminal = yield* Console.Console;
      // Keep the rich message view while stripping terminal controls from remote fields.
      yield* printMessage(message).pipe(
        Effect.provideService(Console.Console, {
          ...terminal,
          log: (...args) =>
            terminal.log(
              ...args.map((value) =>
                typeof value === "string" ? stripMailControlCharacters(value) : value,
              ),
            ),
        }),
      );
      yield* printFields([["URL", url]]);
    }),
  ),
);
