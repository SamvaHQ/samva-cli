import { OrderedSendInput } from "@samva/core/messages/ordered-delivery";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { identity } from "effect/Function";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Messages from "samva/effect/messages";

import {
  apiErrorGuidance,
  CliMessageLifecycleError,
  CliUsageError,
  formatApiError,
  toCliApiError,
} from "../errors";
import { getClientProvider } from "../lib/client";
import { deriveOverride } from "../lib/derive/curated";
import { namespaceField, namespaceFlag } from "../lib/namespace";
import { jsonFlag, printFields, printJson } from "../lib/output";
import { readStdinUtf8 } from "../lib/stdin";
import { waitReasonPhrase } from "../lib/wait-reason";

type Message = Effect.Success<ReturnType<typeof Messages.get>>;
type MessageReceipt = Effect.Success<ReturnType<typeof Messages.send>>;
type MessageDeliveries = Effect.Success<ReturnType<typeof Messages.listDeliveries>>;
type SingleChannelReceipt = Exclude<MessageReceipt, { readonly kind: "ordered" }>;
type OrderedMessage = Extract<Message, { readonly kind: "ordered" }>;
type MessageSummary = Effect.Success<ReturnType<typeof Messages.list.page>>["items"][number];

/** A message read back with its deliveries, the facts its lifecycle is decided from. */
export interface MessageReading {
  readonly message: Message;
  readonly deliveries: MessageDeliveries;
}

/** What the CLI last saw of a message: the send receipt, or a reading. */
export type MessageObservation = MessageReceipt | MessageReading;

const isReading = (observation: MessageObservation): observation is MessageReading =>
  "message" in observation;

export interface MessageProjection {
  readonly id: string;
  readonly status: string;
  /**
   * Why a queued message waits; null when nothing holds it. `screening-unavailable` waits for
   * Samva's content check to recover; `content-review` needs a decision.
   */
  readonly waitReason: string | null;
  /** When Samva expects to decide a content review; null unless `waitReason` is `content-review`. */
  readonly reviewExpectedAt: string | null;
  readonly createdAt: string;
  readonly skippedRecipients: SingleChannelReceipt["skippedRecipients"];
  readonly kind?: "ordered";
  readonly attempts?: OrderedMessage["attempts"];
  readonly deliveredVia?: OrderedMessage["deliveredVia"];
}

export interface MessageReadingProjection extends MessageProjection {
  readonly channel: string | null;
  /** The sending address of an email; null for other channels. */
  readonly from: string | null;
  readonly conversationId: string | null;
  readonly updatedAt: string;
  readonly deliveries: ReadonlyArray<{
    readonly status: string;
    readonly recipient: string | null;
  }>;
}

/**
 * The deliberately small Message shape shared by send, get, and wait. A bare receipt carries only
 * what the send accepted; a reading adds the sender, conversation, and per-recipient status.
 */
export function projectMessage(observation: MessageReading): MessageReadingProjection;
export function projectMessage(observation: MessageObservation): MessageProjection;
export function projectMessage(
  observation: MessageObservation,
): MessageProjection | MessageReadingProjection {
  if (!isReading(observation)) {
    if ("kind" in observation)
      return { ...observation, waitReason: null, reviewExpectedAt: null, skippedRecipients: [] };
    return {
      id: observation.id,
      status: observation.status,
      waitReason: observation.waitReason,
      reviewExpectedAt: observation.reviewExpectedAt,
      createdAt: observation.createdAt,
      skippedRecipients: observation.skippedRecipients,
    };
  }
  const { message, deliveries } = observation;
  if ("kind" in message) {
    return {
      ...message,
      channel: message.deliveredVia,
      from: null,
      waitReason: null,
      reviewExpectedAt: null,
      skippedRecipients: [],
      conversationId: null,
      deliveries: [],
    };
  }
  return {
    id: message.id,
    status: message.status,
    waitReason: message.waitReason,
    reviewExpectedAt: message.reviewExpectedAt,
    createdAt: message.createdAt,
    skippedRecipients: message.skippedRecipients,
    channel: message.channel,
    from: message.from?.address ?? null,
    conversationId: message.conversationId,
    updatedAt: message.updatedAt,
    deliveries:
      "kind" in deliveries
        ? []
        : deliveries.items.map((delivery) => ({
            status: delivery.status,
            recipient: delivery.recipient,
          })),
  };
}

/** The human `Waiting` line: the wait reason in words, with the review time when there is one. */
export const waitingLine = (
  message: Pick<MessageProjection, "waitReason" | "reviewExpectedAt">,
): string | null => {
  if (message.waitReason === null) return null;
  const reason = waitReasonPhrase(message.waitReason);
  return message.reviewExpectedAt === null
    ? reason
    : `${reason} (expected by ${message.reviewExpectedAt})`;
};

export const skippedRecipientsLine = (message: {
  readonly skippedRecipients: ReadonlyArray<{
    readonly address: string;
    readonly reason: string;
    readonly topicId?: string | null | undefined;
  }>;
}): string | null =>
  message.skippedRecipients.length === 0
    ? null
    : message.skippedRecipients
        .map(
          (recipient) =>
            `${recipient.address} (${recipient.reason}${recipient.topicId == null ? "" : `, topic ${recipient.topicId}`})`,
        )
        .join("; ");

const printAttempts = (attempts: OrderedMessage["attempts"]) =>
  Effect.forEach(
    attempts,
    (attempt) =>
      printFields([
        ["Attempt ID", attempt.id],
        ["Channel", attempt.channel],
        ["Status", attempt.status],
        ["Reason", attempt.errorCode],
        ["Confirmed credits", attempt.confirmedCredits],
        [
          "Estimated provider cost",
          attempt.estimatedProviderCost === null
            ? null
            : `${attempt.estimatedProviderCost.amount} ${attempt.estimatedProviderCost.currency}`,
        ],
        [
          "Posted provider charge",
          attempt.postedProviderCharge === null
            ? null
            : `${attempt.postedProviderCharge.amount} ${attempt.postedProviderCharge.currency}`,
        ],
      ]),
    { discard: true, concurrency: 1 },
  );

const printMessage = Effect.fnUntraced(function* (message: MessageReadingProjection) {
  yield* printFields([
    ["Message ID", message.id],
    [message.kind === "ordered" ? "Delivered via" : "Channel", message.channel],
    ["Status", message.status],
    ["From", message.from],
    ["Waiting", waitingLine(message)],
    ["Skipped", skippedRecipientsLine(message)],
    ["Conversation", message.conversationId],
    ["Created", message.createdAt],
    ["Updated", message.updatedAt],
  ]);
  if (message.attempts !== undefined) yield* printAttempts(message.attempts);
});

const printSummary = (message: MessageSummary) =>
  "kind" in message
    ? printFields([
        ["Message ID", message.id],
        ["Status", message.status],
        ["Delivered via", message.deliveredVia],
        ["Created", message.createdAt],
      ])
    : printFields([
        ["Message ID", message.id],
        ["Channel", message.channel],
        ["Direction", message.direction],
        ["Status", message.status],
        ["From", message.from],
        ["To", message.to.join(", ")],
        ["Subject", message.subject],
        ["Waiting", message.waitReason === null ? null : waitReasonPhrase(message.waitReason)],
        ["Created", message.createdAt],
      ]);

type MessageLifecycleSnapshot = {
  readonly status: string;
  readonly deliveries: ReadonlyArray<{ readonly status: string }>;
};

export const classifyMessageLifecycle = (message: MessageLifecycleSnapshot) => {
  const failed = (status: string) =>
    status === "failed" || status === "bounced" || status === "complained";
  const succeeded = (status: string) => status === "delivered" || status === "read";
  const messageStatus = message.status.toLowerCase();
  const deliveryStatuses = message.deliveries.map((delivery) => delivery.status.toLowerCase());
  if (failed(messageStatus) || deliveryStatuses.some(failed)) return "failure";
  if (
    succeeded(messageStatus) ||
    (deliveryStatuses.length > 0 && deliveryStatuses.every(succeeded))
  ) {
    return "success";
  }
  return "pending";
};

/** The lifecycle of an observation; a receipt is judged by its status alone. */
export const lifecycleOf = (observation: MessageObservation) => {
  const reading = isReading(observation) ? observation : undefined;
  const message = isReading(observation) ? observation.message : observation;
  const deliveries = reading?.deliveries;
  if ("kind" in message) {
    switch (message.status) {
      case "delivered":
        return "success";
      case "undelivered":
        return "failure";
      case "unconfirmed":
        return "unconfirmed";
      case "pending":
        return "pending";
    }
  }
  return classifyMessageLifecycle({
    status: message.status,
    deliveries: deliveries === undefined || "kind" in deliveries ? [] : deliveries.items,
  });
};

class MessageStillPending extends Schema.TaggedError<MessageStillPending>()("MessageStillPending", {
  message: Schema.String,
}) {}

export const messageLifecycleError = (
  code: string,
  message: string,
  partialMessage: MessageProjection,
  apiError?: unknown,
) =>
  new CliMessageLifecycleError({
    code,
    message,
    partialMessage,
    api: apiErrorGuidance(apiError),
    next: `samva messages wait ${partialMessage.id}`,
    human: [
      `Message ID    ${partialMessage.id}`,
      `Status        ${partialMessage.status}`,
      ...(waitingLine(partialMessage) === null
        ? []
        : [`Waiting       ${waitingLine(partialMessage)}`]),
      ...(skippedRecipientsLine(partialMessage) === null
        ? []
        : [`Skipped       ${skippedRecipientsLine(partialMessage)}`]),
      `Next          samva messages wait ${partialMessage.id}`,
    ].join("\n"),
  });

/** Default wait budget applied when --timeout is omitted. */
export const DEFAULT_TIMEOUT = "2m";

/**
 * `--timeout` is modelled as an optional flag rather than one with a baked-in
 * default so `Option.isSome` tells callers whether the user actually passed it.
 * The parser owns detection, so a flag *value* of `--timeout` (e.g.
 * `--subject "--timeout"`) and a trailing `--` are not mistaken for the flag.
 */
export const timeoutFlag = Flag.String("timeout").pipe(
  Flag.withDescription("Maximum wait duration (default: 2m; only used with --wait)"),
  Flag.optional,
);

/** Duration.fromInput unit word for each `--timeout` compact-form suffix. */
const DURATION_UNIT_WORD_BY_SUFFIX: Record<string, string> = {
  ms: "millis",
  s: "seconds",
  m: "minutes",
};

export const durationFromFlag = (raw: string) => {
  const invalidTimeout = () =>
    Effect.fail(
      new CliUsageError({
        code: "invalid_timeout",
        message:
          '--timeout must be a positive duration, for example `--timeout 2m` or `--timeout "2 minutes"`.',
      }),
    );
  const compact = /^(\d+(?:\.\d+)?)(ms|s|m|h)$/i.exec(raw);
  const value = compact
    ? `${compact[1]} ${DURATION_UNIT_WORD_BY_SUFFIX[compact[2]?.toLowerCase() ?? ""] ?? "hours"}`
    : raw;
  const isDurationInput = (input: string): input is `${number} ${Duration.Unit}` =>
    /^\d+(?:\.\d+)?\s+(?:nanos?|micros?|millis?|seconds?|minutes?|hours?)$/.test(input);
  if (!isDurationInput(value)) return invalidTimeout();
  return Option.match(Duration.fromInput(value), {
    onNone: invalidTimeout,
    onSome: (duration) =>
      Duration.isFinite(duration) && Duration.toMillis(duration) > 0
        ? Effect.succeed(duration)
        : invalidTimeout(),
  });
};

const apiError = (message: string) => (error: unknown) => toCliApiError(message, error);

const readMessage = Effect.fnUntraced(function* (id: string) {
  const client = yield* getClientProvider;
  const request = Effect.all(
    { message: Messages.get({ id }), deliveries: Messages.listDeliveries({ id }) },
    { concurrency: "unbounded" },
  );
  const reading: MessageReading = yield* client
    .provide(request)
    .pipe(Effect.mapError(apiError("Could not get message")));
  return reading;
});

/** Poll with an owned Effect timeout; interruption cancels the active request/fiber. */
export const waitForMessage = <Initial extends MessageObservation>(
  initial: Initial,
  timeout: Duration.Duration,
) =>
  Effect.gen(function* () {
    let latest: Initial | MessageReading = initial;
    if (lifecycleOf(latest) !== "pending") return latest;
    const id = projectMessage(initial).id;

    const poll = Effect.gen(function* () {
      const reading = yield* readMessage(id);
      latest = reading;
      if (lifecycleOf(reading) === "pending") {
        return yield* new MessageStillPending({
          message: `Message ${id} is ${reading.message.status}.`,
        });
      }
      return reading;
    }).pipe(
      Effect.retry({
        schedule: Schedule.spaced("1 second"),
        while: (error) => Schema.is(MessageStillPending)(error),
      }),
    );

    const result = yield* poll.pipe(
      Effect.timeoutOption(timeout),
      Effect.catch((error) =>
        messageLifecycleError(
          "message_observation_failed",
          formatApiError(`Could not continue observing message ${id}`, error),
          projectMessage(latest),
          error,
        ),
      ),
    );
    return Option.getOrElse(result, (): Initial | MessageReading => latest);
  });

const lifecycleResult = (reading: MessageReading, timeout: Duration.Duration) =>
  Effect.gen(function* () {
    const result = yield* waitForMessage(reading, timeout);
    const resultTerminal = lifecycleOf(result);
    return { observation: result, resultTerminal, timedOut: resultTerminal === "pending" };
  });

const cursorFlag = Flag.String("cursor").pipe(
  Flag.withDescription("Resume after this nextCursor from a previous page"),
  Flag.optional,
);
const limitFlag = Flag.Int("limit").pipe(
  Flag.withDescription("Maximum messages per page"),
  Flag.optional,
);
const statusFlag = Flag.Literals("status", [
  "pending",
  "scheduled",
  "queued",
  "processing",
  "sent",
  "delivered",
  "read",
  "failed",
  "bounced",
  "complained",
  "undelivered",
  "unconfirmed",
]).pipe(Flag.withDescription("Filter by message status"), Flag.optional);
const channelFlag = Flag.Literals("channel", ["email"]).pipe(
  Flag.withDescription("Filter by channel"),
  Flag.optional,
);
const directionFlag = Flag.Literals("direction", ["outbound", "inbound"]).pipe(
  Flag.withDescription("Filter by direction: outbound (sent) or inbound (received)"),
  Flag.optional,
);
const conversationIdFlag = Flag.String("conversation-id").pipe(
  Flag.withDescription("Filter by conversation id"),
  Flag.optional,
);
const contactIdFlag = Flag.String("contact-id").pipe(
  Flag.withDescription("Filter by contact id"),
  Flag.optional,
);
const fromFlag = Flag.String("from").pipe(
  Flag.withDescription("Filter by sender address, matched whole and case-insensitively"),
  Flag.optional,
);
const afterFlag = Flag.String("after").pipe(
  Flag.withDescription("Only messages created after this ISO 8601 instant"),
  Flag.optional,
);
const beforeFlag = Flag.String("before").pipe(
  Flag.withDescription("Only messages created before this ISO 8601 instant"),
  Flag.optional,
);
const allFlag = Flag.Boolean("all").pipe(
  Flag.withDescription("Traverse every page (requires --jsonl)"),
  Flag.withDefault(false),
);

const decodeOrderedSend = Schema.decodeUnknownEffect(Schema.fromJsonString(OrderedSendInput), {
  onExcessProperty: "error",
  errors: "all",
});

const send = deriveOverride(
  "send",
  {
    data: Flag.String("data").pipe(
      Flag.withDescription("Ordered message JSON, or - for piped stdin"),
    ),
    idempotencyKey: Flag.String("idempotency-key").pipe(
      Flag.withSchema(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(255))),
      Flag.withDescription("Stable retry key; generated per call when omitted"),
      Flag.optional,
    ),
    json: jsonFlag,
  },
  {
    prepare: ({ data, idempotencyKey }) =>
      Effect.gen(function* () {
        const source = data === "-" ? yield* readStdinUtf8 : data;
        const payload = yield* decodeOrderedSend(source).pipe(
          Effect.mapError(
            (error) =>
              new CliUsageError({
                code: "ordered_message_invalid",
                message: `--data must match the ordered message contract. ${error.message}`,
              }),
          ),
        );
        return { payload, idempotencyKey: Option.getOrUndefined(idempotencyKey) };
      }),
    call: ({ payload, idempotencyKey }) =>
      Messages.send(payload, idempotencyKey === undefined ? undefined : { idempotencyKey }),
    failure: "Could not submit ordered message",
    render: (receipt) =>
      printFields([
        ["Message ID", receipt.id],
        ["Status", receipt.status],
      ]),
  },
).pipe(
  Command.withDescription(
    "Send a template family to one contact by WhatsApp followed by email when eligible",
  ),
  Command.withExamples([
    {
      command:
        "cat ordered.json | samva messages send --data - --idempotency-key order-ready:123 --json",
    },
  ]),
);

const EMPTY_LOG = "No matching messages in the organization log.";
const SEARCH_MAILBOXES =
  "To search mailbox history, use samva mailboxes all-threads --query <text>.";

/**
 * An empty log can hide mail that a mailbox holds. A status or outbound filter asks about sends,
 * which a mailbox search does not answer.
 */
const couldBeInMailbox = (request: {
  readonly status?: string | undefined;
  readonly direction?: string | undefined;
}) => request.status === undefined && request.direction !== "outbound";

const list = deriveOverride(
  "list",
  {
    cursor: cursorFlag,
    limit: limitFlag,
    status: statusFlag,
    channel: channelFlag,
    direction: directionFlag,
    namespace: namespaceFlag("list"),
    conversationId: conversationIdFlag,
    contactId: contactIdFlag,
    from: fromFlag,
    after: afterFlag,
    before: beforeFlag,
    all: allFlag,
    json: jsonFlag,
  },
  {
    mapInput: ({
      cursor,
      limit,
      status,
      channel,
      direction,
      namespace,
      conversationId,
      contactId,
      from,
      after,
      before,
    }) => ({
      channel: Option.getOrUndefined(channel),
      direction: Option.getOrUndefined(direction),
      status: Option.getOrUndefined(status),
      ...namespaceField(namespace),
      conversationId: Option.getOrUndefined(conversationId),
      contactId: Option.getOrUndefined(contactId),
      from: Option.getOrUndefined(from),
      after: Option.getOrUndefined(after),
      before: Option.getOrUndefined(before),
      limit: Option.getOrUndefined(limit),
      cursor: Option.getOrUndefined(cursor),
    }),
    call: (request) => Messages.list.page(request),
    failure: "Could not list messages",
    paginate: {
      withCursor: (request, cursor) => ({ ...request, cursor }),
      start: (request) => request.cursor,
      emptyWarning: (request) =>
        couldBeInMailbox(request)
          ? { reason: "organization_log_empty", message: `${EMPTY_LOG} ${SEARCH_MAILBOXES}` }
          : undefined,
    },
    render: (data, _input, request) =>
      Effect.gen(function* () {
        if (data.items.length === 0 && data.nextCursor === null)
          return yield* Console.log(
            request.cursor === undefined && couldBeInMailbox(request)
              ? `${EMPTY_LOG} ${SEARCH_MAILBOXES}`
              : EMPTY_LOG,
          );
        for (const message of data.items) {
          yield* printSummary(message);
          yield* Console.log("");
        }
        if (data.nextCursor !== null) yield* printFields([["Next cursor", data.nextCursor]]);
      }),
  },
).pipe(
  Command.withDescription(
    "List organization-visible messages. The organization message log excludes personal mailbox messages and most imported history. An empty result does not rule out a match in a mailbox. To search mailbox history, use samva mailboxes all-threads --query <text>.",
  ),
  Command.withShortDescription("List organization-visible messages"),
  Command.withExamples([
    { command: "samva messages list --channel email --limit 25" },
    { command: "samva messages list --status failed --json" },
    { command: "samva messages list --direction inbound --channel email" },
    { command: "samva messages list --from billing@acme.test" },
    { command: "samva messages list --all --jsonl", description: "Stream every page as JSONL" },
  ]),
);

const get = Command.make("get", { id: Argument.String("id"), json: jsonFlag }).pipe(
  Command.withDescription(
    "Get a message from the organization message log. For a mailbox message, use samva mailboxes read <mailbox-id> <message-id>.",
  ),
  Command.withShortDescription("Get a message from the organization message log"),
  Command.withExamples([{ command: "samva messages get $MESSAGE_ID --json" }]),
  Command.withHandler(({ id, json }) =>
    readMessage(id).pipe(
      Effect.flatMap((reading) =>
        json ? printJson(projectMessage(reading)) : printMessage(projectMessage(reading)),
      ),
      (effect) =>
        json ? effect.pipe(Effect.provideService(References.MinimumLogLevel, "None")) : effect,
    ),
  ),
);

const events = deriveOverride(
  "events",
  {
    id: Argument.String("id"),
    cursor: cursorFlag,
    limit: Flag.Int("limit").pipe(Flag.withDescription("Maximum events per page"), Flag.optional),
    json: jsonFlag,
  },
  {
    mapInput: ({ id, cursor, limit }) => ({
      id,
      cursor: Option.getOrUndefined(cursor),
      limit: Option.getOrUndefined(limit),
    }),
    call: (request) => Messages.getEvents.page(request),
    failure: "Could not list message events",
    render: (data) =>
      Effect.gen(function* () {
        for (const event of data.items)
          yield* printFields([
            ["Message ID", event.messageId],
            ["Event", event.eventType],
            ["Status", event.status],
            ["Time", event.timestamp],
          ]);
        if (data.nextCursor !== null) yield* printFields([["Next cursor", data.nextCursor]]);
      }),
  },
).pipe(
  Command.withDescription("List lifecycle events for a message, oldest first"),
  Command.withExamples([{ command: "samva messages events $MESSAGE_ID --json" }]),
);

const wait = Command.make("wait", {
  id: Argument.String("id"),
  timeout: timeoutFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Wait for a message to be delivered or read"),
  Command.withExamples([
    { command: "samva messages wait $MESSAGE_ID" },
    { command: "samva messages wait $MESSAGE_ID --timeout 30s --json" },
  ]),
  Command.withHandler(({ id, timeout, json }) =>
    Effect.gen(function* () {
      const duration = yield* durationFromFlag(Option.getOrElse(timeout, () => DEFAULT_TIMEOUT));
      const initial = yield* readMessage(id);
      const result = yield* lifecycleResult(initial, duration);
      const projection = projectMessage(result.observation);
      if (result.timedOut) {
        return yield* messageLifecycleError(
          "message_wait_timeout",
          `Timed out waiting for message ${projection.id}; it remains ${projection.status}.`,
          projection,
        );
      }
      if (result.resultTerminal === "failure") {
        return yield* messageLifecycleError(
          "message_terminal_failure",
          `Message ${projection.id} reached terminal status ${projection.status}.`,
          projection,
        );
      }
      if (result.resultTerminal === "unconfirmed") {
        return yield* messageLifecycleError(
          "message_delivery_unconfirmed",
          `Delivery of message ${projection.id} could not be confirmed.`,
          projection,
        );
      }
      if (json) return yield* printJson(projection);
      yield* printMessage(projection);
    }).pipe(json ? Effect.provideService(References.MinimumLogLevel, "None") : identity),
  ),
);

const deliveries = deriveOverride(
  "deliveries",
  { id: Argument.String("id"), json: jsonFlag },
  {
    mapInput: ({ id }) => ({ id }),
    call: (request) => Messages.listDeliveries(request),
    failure: "Could not read message delivery",
    render: (data) =>
      Effect.gen(function* () {
        yield* printFields([
          ["Message ID", data.id],
          ["Status", data.status],
        ]);
        if ("kind" in data) {
          for (const attempt of data.attempts) {
            yield* printAttempts([attempt]);
            yield* printChannelDeliveries(attempt.deliveries);
          }
        } else {
          yield* printChannelDeliveries(data);
        }
      }),
  },
).pipe(
  Command.withDescription(
    "Read delivery timestamps, failures, skipped eligibility, and observed replies",
  ),
);

const printChannelDeliveries = Effect.fnUntraced(function* (
  data: Exclude<MessageDeliveries, { readonly kind: "ordered" }>,
) {
  yield* printFields([["Skipped recipients", skippedRecipientsLine(data)]]);
  for (const item of data.items) {
    yield* printFields([
      ["Recipient", item.recipient],
      ["Status", item.status],
      ["Queued", item.queuedAt],
      ["Provider accepted", item.sentAt],
      ["Delivered", item.deliveredAt],
      ["Read", item.readAt],
      ["Failed", item.failedAt],
      ["Failure", item.error?.message],
    ]);
  }
  for (const endpoint of data.reply.endpoints)
    yield* printFields([
      ["Reply to", endpoint.address],
      ["Mailbox ID", endpoint.mailboxId],
    ]);
  if (data.reply.received !== null)
    yield* printFields([
      ["Reply received", data.reply.received.receivedAt],
      ["Reply message ID", data.reply.received.messageId],
      ["Mailbox thread ID", data.reply.received.thread?.threadId],
    ]);
});

export const messagesCommand = Command.make("messages").pipe(
  Command.withDescription("Inspect organization-visible messages and their lifecycle"),
  Command.withExamples([{ command: "samva messages list --channel email --json" }]),
  Command.withSubcommands([send, list, get, deliveries, events, wait]),
);
