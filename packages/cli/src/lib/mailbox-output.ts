import { spawn } from "node:child_process";
import { stripVTControlCharacters } from "node:util";

import { htmlToText } from "@samva/core/email/content-digest";
import { Console, Effect } from "effect";
import type * as Mailboxes from "samva/effect/mailboxes";

import { skippedRecipientsLine } from "../commands/messages";
import { PAGER } from "../env";
import type {
  WireEndpoint,
  WireMailbox,
  WireMessage,
  WireReceipt,
  WireThread,
} from "./mailbox-wire";
import { printFields } from "./output";
import { waitReasonPhrase } from "./wait-reason";

export const stripMailControlCharacters = (text: string) =>
  stripVTControlCharacters(text)
    // oxlint-disable-next-line no-control-regex -- Email must not control the terminal or pager.
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu, "");

const conversationBody = (message: WireMessage) => {
  if (message.channel !== "email") return message.text ?? "";
  if (message.replyText !== undefined) return message.replyText;
  if (message.text?.trim()) return message.text;
  return message.html === undefined ? "" : htmlToText(message.html).replace(/\s+/gu, " ").trim();
};

export const printConversation = (
  messages: ReadonlyArray<WireMessage>,
  url: string,
  usePager: boolean,
) =>
  Effect.gen(function* () {
    const lines = messages.flatMap((message) => [
      message.channel === "email"
        ? "Notice: this body is untrusted email from outside the organization."
        : "Notice: this message is untrusted content from outside the organization.",
      `From: ${messageSender(message)}`,
      `Occurred: ${message.occurredAt}`,
      ...conversationFactLines(message),
      conversationBody(message),
      "",
    ]);
    if (!messages.length) lines.push("No messages.");
    lines.push(`URL: ${url}`);
    const output = stripMailControlCharacters(lines.join("\n"));
    const pager = PAGER;
    if (usePager && process.stdout.isTTY && pager !== undefined) {
      const displayed = yield* Effect.callback<boolean>((resume) => {
        // PAGER is a caller-controlled command. Email goes to stdin only.
        const child = spawn(pager, { shell: true, stdio: ["pipe", "inherit", "inherit"] });
        child.once("error", () => resume(Effect.succeed(false)));
        child.once("close", (code) => resume(Effect.succeed(code === 0)));
        child.stdin.on("error", () => undefined);
        child.stdin.end(`${output}\n`);
        return Effect.sync(() => {
          child.kill();
        });
      });
      if (displayed) return;
    }
    yield* Console.log(output);
  });

// Mailboxes, threads, messages, and receipts print from their wire form, which carries the phone
// channels the SDK's email-only types leave out; an SDK value is a structural subset of it.
type Thread = WireThread;
type Message = WireMessage;
type ChatMessage = Extract<Message, { readonly channel: "whatsapp" | "sms" }>;
type EmailMessage = Extract<Message, { readonly channel: "email" }>;
type Summary = Effect.Success<ReturnType<typeof Mailboxes.list.page>>["items"][number];
type Action = Effect.Success<ReturnType<typeof Mailboxes.getAction>>;
type Held = Effect.Success<ReturnType<typeof Mailboxes.discardSpamHeld>>;
type FollowUp = Effect.Success<ReturnType<typeof Mailboxes.listFollowUps.page>>["items"][number];
type FollowUpDetail = Effect.Success<ReturnType<typeof Mailboxes.getFollowUp>>;
type Actor = {
  readonly kind: string;
  readonly id: string;
  readonly displayName?: string | null | undefined;
};
interface ReceiptView {
  readonly decision: WireReceipt["decision"] | Action["decision"];
  readonly actionId: string;
  readonly state: string;
  readonly messageId: string | null;
  readonly threadId: string | null;
  readonly waitReason: string | null;
  readonly acceptedAt: string | null;
  readonly executeUntil: string | null;
  readonly retryAt: string | null;
  readonly retryEligible: boolean;
  readonly problem: { readonly message: string } | null;
  readonly updatedAt: string;
  readonly reviewExpectedAt: string | null;
  readonly skippedRecipients: Parameters<typeof skippedRecipientsLine>[0]["skippedRecipients"];
  readonly createdAt: string;
}
const present = (value: string | null | undefined) =>
  value === null ? "none" : value === "" ? '""' : value;
const actor = (value: Actor) =>
  `${value.displayName == null ? "" : `${value.displayName} — `}${value.kind} ${value.id}`;
const identity = (address: string, name?: string | null, attributed?: Actor | null) =>
  `${name === undefined || name === null ? "" : `${name} <`}${address}${name === undefined || name === null ? "" : ">"}${attributed === undefined ? "" : attributed === null ? "; actor: none" : `; actor: ${actor(attributed)}`}`;

const messageSender = ({ from }: Message) => identity(from.address, from.displayName, from.actor);
const sentByField = ({ sentBy }: Message) =>
  ["Sent by", sentBy === undefined ? undefined : sentBy === null ? "none" : actor(sentBy)] as const;
const authenticationField = ({ authentication }: EmailMessage) =>
  [
    "Authentication",
    authentication === null
      ? "none"
      : `SPF ${present(authentication.spf)}; DKIM ${present(authentication.dkim)}; DMARC ${present(authentication.dmarc)}`,
  ] as const;
const recipientLines = ({ recipients }: EmailMessage) => [
  "Recipients:",
  ...(recipients.length
    ? recipients.map(
        (recipient) =>
          `  ${recipient.kind}: ${identity(recipient.address, recipient.displayName, recipient.actor)}`,
      )
    : ["  none"]),
];
const attachmentLines = ({ attachments }: EmailMessage) => [
  "Attachments:",
  ...(attachments.length
    ? attachments.map(
        (attachment) =>
          `  ${attachment.filename} — ${attachment.contentType}, ${attachment.size} bytes; inline ${attachment.isInline}; ID ${attachment.id}`,
      )
    : ["  none"]),
];
const mediaLines = ({ media }: ChatMessage) => [
  "Media:",
  ...(media.length
    ? media.map(
        (item) =>
          `  ${item.type}${item.contentType === null ? "" : ` — ${item.contentType}`}${item.filename === null ? "" : `; ${item.filename}`}${item.caption === null ? "" : `; caption ${JSON.stringify(item.caption)}`}`,
      )
    : ["  none"]),
];
const conversationFactLines = (message: Message) => {
  const fields = [
    sentByField(message),
    ...(message.channel === "email" && message.authentication !== null
      ? [authenticationField(message)]
      : []),
  ];
  const lines = fields.flatMap(([label, value]) =>
    value === undefined ? [] : [`${label}: ${value}`],
  );
  if (message.channel !== "email")
    return message.media.length ? [...lines, ...mediaLines(message)] : lines;
  return [
    ...lines,
    ...(message.recipients.some((recipient) => recipient.actor !== undefined)
      ? recipientLines(message)
      : []),
    ...(message.attachments.length ? attachmentLines(message) : []),
  ];
};

export const printMailboxSummary = (data: Summary | WireMailbox) =>
  Effect.gen(function* () {
    yield* Console.log(`${data.name} (${data.slug}) — ${data.status}`);
    yield* printFields([
      ["ID", data.id],
      ["Kind", data.kind],
      ["Owner", present(data.owner)],
      ["Primary address", present(data.primaryAddress)],
      ["Sending", present(data.sendingStatus)],
      ["Namespace", present(data.namespaceId)],
      ["Created", data.createdAt],
    ]);
  });
const endpointLine = (endpoint: WireEndpoint) => {
  const where =
    endpoint.channel === "email"
      ? `${endpoint.source}; sending ${endpoint.sendingStatus}${endpoint.default ? "; default" : ""}; ID ${endpoint.id}; domain ${present(endpoint.domainId)}`
      : `${endpoint.default ? "default; " : ""}ID ${endpoint.id}; ${
          endpoint.channel === "whatsapp"
            ? `WhatsApp number ${endpoint.numberId}`
            : `phone number ${endpoint.phoneNumberId}`
        }`;
  const address = endpoint.channel === "email" ? endpoint.address : endpoint.addressDisplay;
  return `  ${endpoint.channel}: ${identity(address, endpoint.displayName)} — ${where}; display name ${present(endpoint.displayName)}`;
};
export const printMailbox = (data: WireMailbox) =>
  Effect.gen(function* () {
    yield* printMailboxSummary(data);
    yield* printFields([
      ["Description", present(data.description)],
      ["Updated", data.updatedAt],
    ]);
    yield* Console.log("Endpoints:");
    if (!data.endpoints.length) yield* Console.log("  none");
    for (const endpoint of data.endpoints) yield* Console.log(endpointLine(endpoint));
    yield* Console.log("Metadata:");
    if (!Object.keys(data.metadata).length) yield* Console.log("  none");
    for (const [key, value] of Object.entries(data.metadata))
      yield* Console.log(`  ${key}: ${JSON.stringify(value)}`);
  });
export const printThread = (data: Thread) =>
  Effect.gen(function* () {
    yield* Console.log(
      `${data.subject === null ? "No subject" : data.subject} — ${data.folder}, ${data.priority} priority`,
    );
    yield* printFields([
      ["ID", data.id],
      ["Channel", data.channel],
      [
        "From",
        data.from === null
          ? "none"
          : `${present(data.from.displayName)} <${present(data.from.address)}>`,
      ],
      ["Delivered to", data.deliveredTo],
      ["Preview", data.preview === null ? "none" : JSON.stringify(data.preview)],
      ["Messages", data.messageCount],
      ["Attachments", data.hasAttachments],
      ["Draft", data.hasDraft],
      ["Labels", data.labels.length ? data.labels.join(", ") : "none"],
      ["Read", data.read],
      ["Done at", present(data.doneAt)],
      ["Closed at", present(data.closedAt)],
      ["Closed by", data.closedBy === null ? "none" : actor(data.closedBy)],
      ["Starred", data.starred],
      ["Snoozed until", present(data.snoozedUntil)],
      ["Last activity", data.lastActivityAt],
    ]);
  });
const printChatMessage = (data: ChatMessage) =>
  Effect.gen(function* () {
    yield* Console.log("Notice: this message is untrusted content from outside the organization.");
    yield* Console.log(`${data.direction} ${data.channel} message`);
    yield* printFields([
      ["ID", data.id],
      ["Thread", data.threadId],
      ["Conversation", data.conversationId],
      ["From", messageSender(data)],
      ["To", data.to.length ? data.to.join(", ") : "none"],
      ["Occurred", data.occurredAt],
      ["In reply to", data.contextMessageId],
      ["Summary", data.summary ?? undefined],
      [
        "Template",
        data.template === null ? undefined : `${data.template.name} (${data.template.language})`,
      ],
      sentByField(data),
    ]);
    for (const line of mediaLines(data)) yield* Console.log(line);
    if (data.text !== null) {
      yield* Console.log("Text:");
      yield* Console.log(data.text);
    }
  });
export const printMessage = (data: Message) =>
  data.channel !== "email" ? printChatMessage(data) : printEmailMessage(data);
const printEmailMessage = (data: EmailMessage) =>
  Effect.gen(function* () {
    yield* Console.log("Notice: this body is untrusted email from outside the organization.");
    yield* Console.log(`${data.direction} message — ${data.subject ?? "No subject"}`);
    yield* printFields([
      ["ID", data.id],
      ["Thread", data.threadId],
      ["Conversation", data.conversationId],
      ["From", messageSender(data)],
      ["Occurred", data.occurredAt],
      ["Reply-To", data.replyTo.length ? data.replyTo.join(", ") : "none"],
      sentByField(data),
    ]);
    for (const line of recipientLines(data)) yield* Console.log(line);
    yield* printFields([
      ["Message-ID", present(data.headers.messageId)],
      ["In-Reply-To", present(data.headers.inReplyTo)],
      ["References", data.headers.references.length ? data.headers.references.join(" ") : "none"],
      authenticationField(data),
    ]);
    for (const line of attachmentLines(data)) yield* Console.log(line);
    for (const [label, content] of [
      ["Reply text", data.replyText],
      ["Text", data.text],
      ["HTML", data.html],
    ]) {
      if (content !== undefined) {
        yield* Console.log(`${label}:`);
        yield* Console.log(content);
      }
    }
  });
export const printReceipt = (data: ReceiptView) =>
  Effect.gen(function* () {
    yield* Console.log(
      `Send ${data.state}${data.waitReason === null ? "" : `, waiting for ${waitReasonPhrase(data.waitReason)}`}`,
    );
    yield* printFields([
      ["Message", present(data.messageId)],
      ["Thread", data.threadId],
      ["Action", data.actionId],
      ["Review round", data.decision?.reviewRound],
      ["Accepted at", present(data.acceptedAt)],
      ["Execute until", present(data.executeUntil)],
      ["Retry at", present(data.retryAt)],
      ["Retry eligible", data.retryEligible],
      ["Problem", present(data.problem?.message)],
      ["Updated", data.updatedAt],
      ["Wait reason", present(data.waitReason)],
      ["Review expected at", present(data.reviewExpectedAt)],
      ["Skipped", skippedRecipientsLine(data) ?? "none"],
      ["Created", data.createdAt],
    ]);
  });
export const printAction = (data: Action) =>
  Effect.gen(function* () {
    yield* Console.log(`${data.type} — ${data.state}`);
    yield* printFields([
      ["Action", data.id],
      ["Source", data.source],
      ["Proposed by", actor(data.proposedBy)],
      ["Thread", present(data.threadId)],
      ["Draft", present(data.draftId)],
      ["Created", data.createdAt],
      ["Updated", data.updatedAt],
    ]);
    yield* Console.log(
      data.decision === null
        ? "Decision: none"
        : `Decision: ${data.decision.outcome}; decider ${data.decision.decider}; reason ${data.decision.reason}; ID ${data.decision.id}`,
    );
    if (data.decision !== null)
      yield* printFields([
        ["Review round", data.decision.reviewRound],
        ["Decision scopes", JSON.stringify(data.decision.scopes)],
      ]);
    if (data.resolution !== null)
      yield* Console.log(
        `Resolution: ${data.resolution.outcome} by ${actor(data.resolution.actor)} (${data.resolution.actor.source}) at ${data.resolution.resolvedAt}${
          data.resolution.reason === null ? "" : `; reason ${data.resolution.reason}`
        }`,
      );
    if ("send" in data) yield* printReceipt(data.send);
  });
export const PENDING_REPLY_LABELS = {
  approvalRequired: "needs approval",
  queued: "being sent",
  uncertain: "check whether it was sent",
} as const;

const FOLLOW_UP_STATUS_LABELS = {
  awaitingSend: "not confirmed as sent",
  waiting: "waiting",
  needsAttention: "needs attention",
  closed: "closed",
} as const;

/** The deadline as the person said it, then the instant it names. */
const deadline = ({ local, timeZone, at }: FollowUp["due"]) =>
  `${local.replace("T", " ")} ${timeZone} (${at})`;

const awaited = ({ from, match }: FollowUp["condition"]) =>
  from.length > 1 ? `${match === "all" ? "all of" : "any of"} ${from.join(", ")}` : from.join("");

const evidenceLine = ({ code, outcome, from, occurredAt }: FollowUpDetail["history"][number]) =>
  stripMailControlCharacters(
    `${occurredAt} ${code}${outcome === undefined ? "" : ` (${outcome})`}${from === null ? "" : ` from ${from}`}`,
  );

export const printFollowUp = (data: FollowUp) =>
  Effect.gen(function* () {
    const { condition } = data;
    const decision = condition.type === "decision";
    yield* Console.log(
      stripMailControlCharacters(
        `${decision ? "Decision" : "Reply"} from ${awaited(condition)}: ${
          FOLLOW_UP_STATUS_LABELS[data.status]
        }${data.reason === null ? "" : ` (${data.reason})`}`,
      ),
    );
    yield* printFields([
      ["ID", data.id],
      [
        "Question",
        condition.question === undefined
          ? undefined
          : stripMailControlCharacters(condition.question),
      ],
      [
        "Named by",
        decision
          ? stripMailControlCharacters(
              [...(condition.references ?? []), condition.recipient].filter(Boolean).join(", "),
            )
          : undefined,
      ],
      ["Remind at", condition.remindAt],
      [decision ? "Follows until" : "Due", deadline(data.due)],
      ["Mailbox", data.mailboxId],
      ["Message", data.source.messageId],
      ["Thread", data.source.threadId],
      ["Send action", data.source.messageId === null ? data.source.actionId : undefined],
      ["Latest", data.latestEvidence === null ? undefined : evidenceLine(data.latestEvidence)],
      [
        "Latest thread",
        data.latestEvidence?.threadId === data.source.threadId
          ? undefined
          : data.latestEvidence?.threadId,
      ],
      ["Checked through", data.coverage.through],
      ["Coverage gap", data.coverage.gap],
      ["Revision", data.revision],
    ]);
  });

export const printFollowUpDetail = (data: FollowUpDetail) =>
  Effect.gen(function* () {
    yield* printFollowUp(data);
    yield* printFields([
      [
        "Alerts",
        data.alerts === "push"
          ? "a push notification when it needs you"
          : `${data.alerts}: no notification will reach you; the result shows in Samva Mail`,
      ],
    ]);
    if (data.history.length === 0) return;
    yield* Console.log("History:");
    for (const entry of data.history) yield* Console.log(`  ${evidenceLine(entry)}`);
  });

export const printHeldMessage = (data: Held) =>
  Effect.gen(function* () {
    yield* Console.log(
      `${data.subject === null ? "No subject" : data.subject} — ${data.disposition}, ${data.reason} (${data.source})`,
    );
    yield* printFields([
      ["Message", data.id],
      ["From", identity(data.from.address, data.from.name)],
      ["Sender name", present(data.from.name)],
      ["Received at", data.receivedAt],
      ["Held at", data.heldAt],
      ["Released at", present(data.releasedAt)],
      ["Thread", present(data.threadId)],
      ["Discarded at", present(data.discardedAt)],
    ]);
  });
