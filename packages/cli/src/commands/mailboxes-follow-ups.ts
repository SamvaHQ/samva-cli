import {
  mailFollowUpStatuses,
  MailFollowUpDecisionConditionInput,
  MailFollowUpDueInput,
  PersonalFollowUpInput,
} from "@samva/core/mailboxes/follow-up";
import { MailboxId, MailboxThreadId, MailFollowUpId, MessageId } from "@samva/core/shared/base";
import { Console, Effect, Option, Schema } from "effect";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Mailboxes from "samva/effect/mailboxes";

import { CliUsageError } from "../errors";
import { deriveOverride } from "../lib/derive/curated";
import { mailboxApiError } from "../lib/mailbox-errors";
import {
  PENDING_REPLY_LABELS,
  printFollowUp,
  printFollowUpDetail,
  stripMailControlCharacters,
} from "../lib/mailbox-output";
import { jsonFlag, printFields } from "../lib/output";
import { printRequestPreview } from "../lib/request-preview";

const usage = (code: string, message: string) => new CliUsageError({ code, message });

const followUpIdArgument = Argument.String("follow-up-id").pipe(
  Argument.withDescription("Follow-up id; `samva mailboxes follow-ups list` shows it"),
  Argument.withSchema(MailFollowUpId),
);
const mailboxIdsFlag = Flag.String("mailbox-id").pipe(
  Flag.withDescription("Only this mailbox (repeatable)"),
  Flag.withSchema(MailboxId),
  Flag.atLeast(0),
);
const limitFlag = Flag.Int("limit").pipe(Flag.withDescription("Items per page"), Flag.optional);
const cursorFlag = Flag.String("cursor").pipe(
  Flag.withDescription("Resume after this nextCursor from a previous page"),
  Flag.optional,
);
const instantFlag = (name: string, description: string) =>
  Flag.String(name).pipe(
    Flag.withDescription(description),
    Flag.withSchema(Schema.DateFromString),
    Flag.optional,
    Flag.map(Option.map((instant) => instant.toISOString())),
  );
const dryRunFlag = Flag.Boolean("dry-run").pipe(
  Flag.withDescription("Preview the request without sending it"),
  Flag.withDefault(false),
);
const DUE_HELP = "The deadline as a local time, YYYY-MM-DDTHH:mm, with no offset";
const TIME_ZONE_HELP = "IANA time zone of the deadline, such as Europe/London";
const FROM_HELP = "Whose reply ends the wait (repeatable); defaults to the outside recipients";
const MATCH_HELP = "any: one reply is enough (default). all: each has to answer";
const matchFlag = (name: string) =>
  Flag.Literals(name, ["any", "all"]).pipe(Flag.withDescription(MATCH_HELP), Flag.optional);

const decodeDue = (due: string, timeZone: string, dueFlag: string, zoneFlag: string) =>
  Schema.decodeEffect(MailFollowUpDueInput)({ local: due, timeZone }).pipe(
    Effect.mapError(() =>
      usage(
        "follow_up_due_invalid",
        `${dueFlag} takes YYYY-MM-DDTHH:mm with no offset, and ${zoneFlag} an IANA time zone such as Europe/London.`,
      ),
    ),
  );

const condition = (from: ReadonlyArray<string>, match: Option.Option<"any" | "all">) =>
  from.length === 0 && Option.isNone(match)
    ? undefined
    : {
        type: "reply" as const,
        ...(from.length ? { from } : {}),
        ...(Option.isSome(match) ? { match: match.value } : {}),
      };

const REMIND_HELP =
  "An earlier nudge if nothing is decided by this local time, YYYY-MM-DDTHH:mm; following goes on";
const caseFlags = {
  reference: Flag.String("reference").pipe(
    Flag.withDescription(
      "Exact text that names the case in the subject or body, such as a case number (repeatable; any one is enough)",
    ),
    Flag.atLeast(0),
  ),
  recipient: Flag.String("recipient").pipe(
    Flag.withDescription("An alias used only for this case, such as you+appeal521@example.com"),
    Flag.optional,
  ),
  remind: Flag.String("remind").pipe(Flag.withDescription(REMIND_HELP), Flag.optional),
};

interface CaseInput {
  readonly question: string;
  readonly from: ReadonlyArray<string>;
  readonly reference: ReadonlyArray<string>;
  readonly recipient: Option.Option<string>;
  readonly remind: Option.Option<string>;
  readonly timeZone: Option.Option<string>;
}

const decisionCondition = Effect.fnUntraced(function* (input: CaseInput) {
  if (Option.isSome(input.remind) && Option.isNone(input.timeZone))
    return yield* usage("follow_up_due_required", "--remind needs --time-zone.");
  const remind =
    Option.isSome(input.remind) && Option.isSome(input.timeZone)
      ? yield* decodeDue(input.remind.value, input.timeZone.value, "--remind", "--time-zone")
      : undefined;
  return yield* Schema.decodeEffect(MailFollowUpDecisionConditionInput)({
    type: "decision",
    question: input.question,
    from: input.from,
    ...(input.reference.length ? { references: input.reference } : {}),
    ...(Option.isSome(input.recipient) ? { recipient: input.recipient.value } : {}),
    ...(remind === undefined ? {} : { remind }),
  }).pipe(
    Effect.mapError(() =>
      usage(
        "follow_up_case_invalid",
        "A decision takes a --question of 3 to 280 characters, 1 to 5 --from addresses or domains, up to 5 --reference values of 3 characters or more, and one --recipient address.",
      ),
    ),
  );
});

/** The follow-up `send` and `reply` can ask for together with the email. */
export const sendFollowUpFlags = {
  followUpDue: Flag.String("follow-up-due").pipe(
    Flag.withDescription(
      `Email only: privately follow up if no reply arrives by this local time (YYYY-MM-DDTHH:mm). It starts once the send is confirmed and sends nothing more`,
    ),
    Flag.optional,
  ),
  followUpTimeZone: Flag.String("follow-up-time-zone").pipe(
    Flag.withDescription("IANA time zone of --follow-up-due, such as Europe/London"),
    Flag.optional,
  ),
  followUpFrom: Flag.String("follow-up-from").pipe(
    Flag.withDescription(FROM_HELP),
    Flag.atLeast(0),
  ),
  followUpMatch: matchFlag("follow-up-match"),
};

export interface SendFollowUpInput {
  readonly followUpDue: Option.Option<string>;
  readonly followUpTimeZone: Option.Option<string>;
  readonly followUpFrom: ReadonlyArray<string>;
  readonly followUpMatch: Option.Option<"any" | "all">;
}

/** The send's `personalFollowUp`, or nothing when no `--follow-up-*` flag was given. */
export const sendFollowUp = Effect.fnUntraced(function* (input: SendFollowUpInput) {
  const asked = condition(input.followUpFrom, input.followUpMatch);
  if (Option.isNone(input.followUpDue) && Option.isNone(input.followUpTimeZone) && !asked)
    return undefined;
  if (Option.isNone(input.followUpDue) || Option.isNone(input.followUpTimeZone))
    return yield* usage(
      "follow_up_due_required",
      "A follow-up needs both --follow-up-due and --follow-up-time-zone.",
    );
  const due = yield* decodeDue(
    input.followUpDue.value,
    input.followUpTimeZone.value,
    "--follow-up-due",
    "--follow-up-time-zone",
  );
  return yield* Schema.decodeEffect(PersonalFollowUpInput)({
    due,
    ...(asked ? { condition: asked } : {}),
  }).pipe(
    Effect.mapError(() =>
      usage("follow_up_from_invalid", "--follow-up-from takes up to 20 email addresses."),
    ),
  );
});

/** What a send with a follow-up adds to its receipt, which does not name the follow-up. */
export const printSendFollowUp = Console.log(
  "Follow-up saved with this send; it starts once the send is confirmed. See `samva mailboxes follow-ups list`.",
);

const list = deriveOverride(
  "list",
  {
    mailboxId: mailboxIdsFlag,
    threadId: Flag.String("thread-id").pipe(Flag.withSchema(MailboxThreadId), Flag.optional),
    status: Flag.Literals("status", mailFollowUpStatuses).pipe(
      Flag.withDescription("Only this status (repeatable); everything still open by default"),
      Flag.atLeast(0),
    ),
    dueBefore: instantFlag("due-before", "Only follow-ups due by this ISO 8601 instant"),
    limit: limitFlag,
    cursor: cursorFlag,
    all: Flag.Boolean("all").pipe(
      Flag.withDescription("Traverse every page (requires --jsonl)"),
      Flag.withDefault(false),
    ),
    json: jsonFlag,
  },
  {
    mapInput: ({ mailboxId, threadId, status, dueBefore, limit, cursor }) => ({
      mailboxId: mailboxId.length ? mailboxId : undefined,
      threadId: Option.getOrUndefined(threadId),
      status: status.length ? status : undefined,
      dueBefore: Option.getOrUndefined(dueBefore),
      limit: Option.getOrUndefined(limit),
      cursor: Option.getOrUndefined(cursor),
    }),
    call: (request) => Mailboxes.listFollowUps.page(request),
    failure: (error) => mailboxApiError("Could not list follow-ups", error),
    paginate: {
      withCursor: (request, cursor) => ({ ...request, cursor }),
      start: (request) => request.cursor,
      stopOnEmpty: true,
    },
    render: (data) =>
      Effect.gen(function* () {
        if (data.items.length === 0) yield* Console.log("No follow-ups found.");
        for (const item of data.items) yield* printFollowUp(item);
        if (data.nextCursor !== null) yield* printFields([["Next cursor", data.nextCursor]]);
      }),
  },
).pipe(
  Command.withDescription(
    "List your private email follow-ups, the earliest deadline first: every open one unless --status says otherwise",
  ),
  Command.withShortDescription("List your email follow-ups"),
  Command.withExamples([
    { command: "samva mailboxes follow-ups list" },
    {
      command: "samva mailboxes follow-ups list --status needsAttention --json",
      description: "Only what needs you",
    },
  ]),
);

const get = deriveOverride(
  "get",
  { followUpId: followUpIdArgument, json: jsonFlag },
  {
    mapInput: ({ followUpId }) => ({ followUpId }),
    call: (request) => Mailboxes.getFollowUp(request),
    failure: (error) => mailboxApiError("Could not read follow-up", error),
    render: (data) => printFollowUpDetail(data),
  },
).pipe(
  Command.withDescription(
    "Read one of your follow-ups with its history, and whether a notification would reach you",
  ),
  Command.withExamples([
    { command: "samva mailboxes follow-ups get mfup_1234567890123456 --json" },
  ]),
);

const create = deriveOverride(
  "create",
  {
    mailbox: Argument.String("mailbox-id").pipe(
      Argument.withDescription("Mailbox id (mbx_...) that sent the email"),
      Argument.withSchema(MailboxId),
    ),
    message: Argument.String("message-id").pipe(
      Argument.withDescription("An email the mailbox sent (msg_...)"),
      Argument.withSchema(MessageId),
    ),
    due: Flag.String("due").pipe(Flag.withDescription(DUE_HELP)),
    timeZone: Flag.String("time-zone").pipe(Flag.withDescription(TIME_ZONE_HELP)),
    from: Flag.String("from").pipe(Flag.withDescription(FROM_HELP), Flag.atLeast(0)),
    match: matchFlag("match"),
    afterMessage: Flag.String("after-message").pipe(
      Flag.withDescription(
        "The last message you have seen in this conversation, to wait for a reply after it",
      ),
      Flag.withSchema(MessageId),
      Flag.optional,
    ),
    idempotencyKey: Flag.String("idempotency-key").pipe(Flag.optional),
    dryRun: dryRunFlag,
    json: jsonFlag,
  },
  {
    prepare: ({ mailbox, message, due, timeZone, from, match, afterMessage }) =>
      Effect.gen(function* () {
        const deadline = yield* decodeDue(due, timeZone, "--due", "--time-zone");
        const asked = condition(from, match);
        return {
          mailboxId: mailbox,
          messageId: message,
          due: deadline,
          ...(asked ? { condition: asked } : {}),
          ...(Option.isSome(afterMessage) ? { after: afterMessage.value } : {}),
        };
      }),
    preview: {
      data: (request) => ({
        dryRun: true,
        method: "POST",
        path: "/v1/mailboxes/follow-ups",
        payload: request,
      }),
      render: (request) => printRequestPreview("POST", "/v1/mailboxes/follow-ups", request),
    },
    call: (request, { idempotencyKey }) =>
      Mailboxes.createFollowUp(request, {
        idempotencyKey: Option.getOrUndefined(idempotencyKey),
      }),
    failure: (error) => mailboxApiError("Could not create follow-up", error),
    render: (data) => printFollowUpDetail(data),
  },
).pipe(
  Command.withDescription(
    "Privately follow an email a mailbox already sent until a deadline. It keeps running while you can read the mailbox, and never sends, reads, moves or answers mail. Automatic replies and other people do not count",
  ),
  Command.withShortDescription("Follow up on a sent email"),
  Command.withExamples([
    {
      command:
        "samva mailboxes follow-ups create mbx_1234567890123456 msg_1234567890123456 --due 2027-01-08T09:00 --time-zone Europe/London --from ana@example.com",
    },
  ]),
);

const createDecision = deriveOverride(
  "create-decision",
  {
    mailbox: Argument.String("mailbox-id").pipe(
      Argument.withDescription("Mailbox id (mbx_...) the decision will arrive in"),
      Argument.withSchema(MailboxId),
    ),
    question: Flag.String("question").pipe(
      Flag.withDescription(
        'What is being decided, in one sentence, such as "Is appeal 521 upheld?"',
      ),
    ),
    from: Flag.String("from").pipe(
      Flag.withDescription("Who decides: an exact address or a domain (repeatable)"),
      Flag.atLeast(1),
    ),
    ...caseFlags,
    message: Flag.String("message").pipe(
      Flag.withDescription("Any email in the conversation the case started from (msg_...)"),
      Flag.withSchema(MessageId),
      Flag.optional,
    ),
    due: Flag.String("due").pipe(
      Flag.withDescription(
        "When following ends, as a local time, YYYY-MM-DDTHH:mm; 30 days from now by default, at most 180",
      ),
      Flag.optional,
    ),
    timeZone: Flag.String("time-zone").pipe(
      Flag.withDescription("IANA time zone of --due and --remind, such as Europe/London"),
      Flag.optional,
    ),
    idempotencyKey: Flag.String("idempotency-key").pipe(Flag.optional),
    dryRun: dryRunFlag,
    json: jsonFlag,
  },
  {
    prepare: ({ mailbox, message, due, ...decision }) =>
      Effect.gen(function* () {
        if (Option.isSome(due) && Option.isNone(decision.timeZone))
          return yield* usage("follow_up_due_required", "--due needs --time-zone.");
        return {
          mailboxId: mailbox,
          ...(Option.isSome(message) ? { messageId: message.value } : {}),
          condition: yield* decisionCondition(decision),
          ...(Option.isSome(due) && Option.isSome(decision.timeZone)
            ? { due: yield* decodeDue(due.value, decision.timeZone.value, "--due", "--time-zone") }
            : {}),
        };
      }),
    preview: {
      data: (request) => ({
        dryRun: true,
        method: "POST",
        path: "/v1/mailboxes/follow-ups",
        payload: request,
      }),
      render: (request) => printRequestPreview("POST", "/v1/mailboxes/follow-ups", request),
    },
    call: (request, { idempotencyKey }) =>
      Mailboxes.createFollowUp(request, {
        idempotencyKey: Option.getOrUndefined(idempotencyKey),
      }),
    failure: (error) => mailboxApiError("Could not follow the decision", error),
    render: (data) => printFollowUpDetail(data),
  },
).pipe(
  Command.withDescription(
    "Privately follow one named case until someone decides it, across every conversation the mailbox receives. Pass --reference, --recipient or --message to tell it from the sender's other mail. Until it ends, Samva's AI reads the text of matching mail, never attachments, at no extra charge",
  ),
  Command.withShortDescription("Follow a decision on a named case"),
  Command.withExamples([
    {
      command:
        'samva mailboxes follow-ups create-decision mbx_1234567890123456 --question "Is appeal 521 upheld?" --from example.com --reference "Appeal 521" --due 2027-02-26T18:00 --time-zone Europe/London',
    },
  ]),
);

const update = deriveOverride(
  "update",
  {
    followUpId: followUpIdArgument,
    revision: Flag.Int("revision").pipe(
      Flag.withDescription("The revision you last read; a newer one is refused with 409"),
    ),
    due: Flag.String("due").pipe(Flag.withDescription(DUE_HELP), Flag.optional),
    timeZone: Flag.String("time-zone").pipe(Flag.withDescription(TIME_ZONE_HELP), Flag.optional),
    from: Flag.String("from").pipe(
      Flag.withDescription("Replace whose reply ends the wait (repeatable)"),
      Flag.atLeast(0),
    ),
    match: matchFlag("match"),
    question: Flag.String("question").pipe(
      Flag.withDescription(
        "For a followed decision: replace the case, together with --from and what names it",
      ),
      Flag.optional,
    ),
    ...caseFlags,
    state: Flag.Literals("state", ["open", "done", "stopped"]).pipe(
      Flag.withDescription("done: you handled it. stopped: stop following. open: reopen it"),
      Flag.optional,
    ),
    dryRun: dryRunFlag,
    json: jsonFlag,
  },
  {
    prepare: ({
      followUpId,
      revision,
      due,
      timeZone,
      from,
      match,
      question,
      reference,
      recipient,
      remind,
      state,
    }) =>
      Effect.gen(function* () {
        const zoned = Option.isSome(due) || Option.isSome(remind);
        if (zoned !== Option.isSome(timeZone))
          return yield* usage("follow_up_due_required", "Pass --due and --time-zone together.");
        const namesCase = reference.length > 0 || Option.isSome(recipient) || Option.isSome(remind);
        if (Option.isNone(question) && namesCase)
          return yield* usage(
            "follow_up_case_needs_question",
            "--reference, --recipient and --remind describe a decision and need --question.",
          );
        if (Option.isSome(question) && Option.isSome(match))
          return yield* usage("follow_up_match_reply_only", "--match is for replies.");
        // The API reads a condition without `from` as the email's outside recipients again.
        if (Option.isSome(match) && from.length === 0)
          return yield* usage("follow_up_match_needs_from", "--match needs --from.");
        const asked = Option.isSome(question)
          ? yield* decisionCondition({
              question: question.value,
              from,
              reference,
              recipient,
              remind,
              timeZone,
            })
          : condition(from, match);
        if (Option.isNone(due) && asked === undefined && Option.isNone(state))
          return yield* usage(
            "follow_up_no_change",
            "Pass --due with --time-zone, --from, --question, or --state.",
          );
        return {
          followUpId,
          expectedRevision: revision,
          ...(Option.isSome(due) && Option.isSome(timeZone)
            ? { due: yield* decodeDue(due.value, timeZone.value, "--due", "--time-zone") }
            : {}),
          ...(asked ? { condition: asked } : {}),
          ...(Option.isSome(state) ? { state: state.value } : {}),
        };
      }),
    preview: {
      data: ({ followUpId, ...payload }) => ({
        dryRun: true,
        method: "PATCH",
        path: `/v1/mailboxes/follow-ups/${followUpId}`,
        payload,
      }),
      render: ({ followUpId, ...payload }) =>
        printRequestPreview("PATCH", `/v1/mailboxes/follow-ups/${followUpId}`, payload),
    },
    call: (request) => Mailboxes.updateFollowUp(request),
    failure: (error) => mailboxApiError("Could not update follow-up", error),
    render: (data) => printFollowUpDetail(data),
  },
).pipe(
  Command.withDescription(
    "Move the deadline, change whose reply counts or the case being followed, or mark a follow-up done, stopped or open again. Opening a decision Samva found sets that email aside and goes on following. It sends nothing",
  ),
  Command.withShortDescription("Change, finish or stop a follow-up"),
  Command.withExamples([
    {
      command:
        "samva mailboxes follow-ups update mfup_1234567890123456 --revision 1 --state stopped",
    },
    {
      command:
        "samva mailboxes follow-ups update mfup_1234567890123456 --revision 1 --due 2027-01-11T09:00 --time-zone Europe/London",
    },
  ]),
);

export const mailboxesFollowUpsCommand = Command.make("follow-ups").pipe(
  Command.withDescription(
    "Your private follow-ups on sent email and on decisions: who you await, and by when",
  ),
  Command.withSubcommands([list, create, createDecision, get, update]),
);

export const mailboxesWaitingCommand = deriveOverride(
  "waiting",
  {
    on: Flag.Literals("on", ["me", "them"]).pipe(
      Flag.withDescription("me: what you owe others. them: what others owe you"),
    ),
    mailboxId: mailboxIdsFlag,
    after: instantFlag("after", "Only conversations active after this ISO 8601 instant"),
    before: instantFlag("before", "Only conversations last active before this ISO 8601 instant"),
    limit: limitFlag,
    cursor: cursorFlag,
    json: jsonFlag,
  },
  {
    mapInput: ({ on, mailboxId, after, before, limit, cursor }) => ({
      on,
      mailboxId: mailboxId.length ? mailboxId : undefined,
      after: Option.getOrUndefined(after),
      before: Option.getOrUndefined(before),
      limit: Option.getOrUndefined(limit),
      cursor: Option.getOrUndefined(cursor),
    }),
    call: (request) => Mailboxes.listWaiting.page(request),
    failure: (error) => mailboxApiError("Could not list who is waiting", error),
    render: ({ followUps, items, nextCursor, coverage }, { on }) =>
      Effect.gen(function* () {
        if (followUps !== null) {
          yield* Console.log("Follow-ups you set:");
          if (followUps.items.length === 0)
            yield* Console.log(on === "me" ? "None need you." : "None are waiting on anyone.");
          for (const item of followUps.items) yield* printFollowUp(item);
          if (followUps.hasMore)
            yield* Console.log("There are more: `samva mailboxes follow-ups list`.");
          if (followUps.awaitingSend > 0)
            yield* Console.log(
              `Not listed: ${followUps.awaitingSend} on email not yet confirmed as sent.`,
            );
        }
        yield* Console.log("Suggested from your email (not promises or deadlines):");
        if (items.length === 0)
          yield* Console.log(
            nextCursor === null
              ? "None in the conversations checked."
              : "None on this page; more conversations remain.",
          );
        for (const item of items) {
          // Subjects and senders are written by outsiders.
          yield* Console.log(stripMailControlCharacters(item.subject ?? "No subject"));
          yield* printFields([
            ["Thread", item.threadId],
            ["Mailbox", `${item.mailbox.address} (${item.mailbox.id})`],
            [
              "From",
              item.from === null
                ? undefined
                : stripMailControlCharacters(
                    `${item.from.displayName ?? ""} <${item.from.address}>`,
                  ).trim(),
            ],
            ["Why", item.basis],
            ["Promised by", item.promisedBy],
            ["Assigned to you", item.assignedToYou ? "yes" : undefined],
            [
              "Reply waiting",
              item.pendingReply ? PENDING_REPLY_LABELS[item.pendingReply.state] : undefined,
            ],
            ["Last activity", item.lastActivityAt],
          ]);
        }
        yield* printFields([
          [
            "Checked",
            `${coverage.threadsChecked} conversations on this page, ${coverage.mailboxCount} mailboxes`,
          ],
          ["Oldest activity", coverage.oldestActivityAt],
          ["Newest activity", coverage.newestActivityAt],
          ["Unclear", coverage.unclear || undefined],
          ["Not read by Focus", coverage.assessments.missing || undefined],
          ["Read before the latest message", coverage.assessments.stale || undefined],
          ["Unreadable", coverage.unreadable.join(", ")],
          ["Next cursor", nextCursor],
        ]);
      }),
  },
).pipe(
  Command.withDescription(
    "See what you owe and who owes you: the follow-ups you set, then suggestions from email, each with its reason. A follow-up that passed its deadline with no reply stays under --on them",
  ),
  Command.withShortDescription("See what you owe and who owes you"),
  Command.withExamples([
    { command: "samva mailboxes waiting --on me" },
    { command: "samva mailboxes waiting --on them --json" },
  ]),
);
