import { MailboxSendReceipt } from "@samva/core/mailboxes/send";
import { onboardingReviewNextStep } from "@samva/core/shared/errors";
import { formatReportedDiagnostic } from "@samva/core/shared/template-diagnostics";
import { TemplateSourceError } from "@samva/core/templates/source-error";
import * as CliError from "effect/cli/CliError";
import * as HttpClientError from "effect/http/HttpClientError";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import { ConflictError } from "samva/effect";

import { idListGuidance } from "./lib/id-guidance";

const ApiErrorGuidanceSchema = Schema.Struct({
  reason: Schema.String,
  status: Schema.Finite,
  details: Schema.Record(Schema.String, Schema.Unknown),
  next: Schema.optional(Schema.String),
});

/**
 * A user-facing CLI error. Its `message` is printed to stderr and the process
 * exits non-zero. Use this for expected failures (missing key, API errors,
 * bad input) — not for programmer bugs, which should surface as defects.
 */
export class SamvaCliError extends Schema.TaggedError<SamvaCliError>()("SamvaCliError", {
  message: Schema.String,
  api: Schema.optional(ApiErrorGuidanceSchema),
  details: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
}) {}

/** Expected process failures remain typed through the CLI boundary. */
export class CliUsageError extends Schema.TaggedError<CliUsageError>()("CliUsageError", {
  message: Schema.String,
  code: Schema.String,
  next: Schema.optional(Schema.String),
}) {}

export class CliConfigError extends Schema.TaggedError<CliConfigError>()("CliConfigError", {
  message: Schema.String,
  code: Schema.String,
}) {}

export class CliAuthError extends Schema.TaggedError<CliAuthError>()("CliAuthError", {
  message: Schema.String,
  code: Schema.String,
}) {}

export class CliTimeoutError extends Schema.TaggedError<CliTimeoutError>()("CliTimeoutError", {
  message: Schema.String,
  code: Schema.String,
}) {}

/** A completed operation failed, but its structured result remains authoritative. */
export class CliResultError extends Schema.TaggedError<CliResultError>()("CliResultError", {
  message: Schema.String,
  code: Schema.String,
  result: Schema.Unknown,
  human: Schema.String,
}) {}

/**
 * A lifecycle command rendered its last authoritative Message before failing.
 * The process boundary preserves that output by branching on this class
 * (`instanceof`), so no marker field is needed on the error itself.
 */
export class CliMessageLifecycleError extends Schema.TaggedError<CliMessageLifecycleError>()(
  "CliMessageLifecycleError",
  {
    message: Schema.String,
    code: Schema.String,
    partialMessage: Schema.Unknown,
    api: Schema.optional(ApiErrorGuidanceSchema),
    next: Schema.String,
    human: Schema.String,
  },
) {}

export const processErrorCode = (error: unknown): number => {
  if ([401, 403].includes(apiErrorGuidance(error)?.status ?? 0)) return 4;
  if (CliError.isCliError(error)) return 2;
  if (Schema.is(CliUsageError)(error) || Schema.is(CliConfigError)(error)) return 2;
  if (Schema.is(CliAuthError)(error)) return 4;
  if (Schema.is(CliTimeoutError)(error)) return 124;
  if (Schema.is(CliResultError)(error)) return 1;
  if (Schema.is(CliMessageLifecycleError)(error))
    return error.code === "message_wait_timeout" ? 124 : 1;
  return 1;
};

export const processErrorReason = (error: unknown): string => {
  if (CliError.isCliError(error)) return "usage_error";
  if (Schema.is(CliUsageError)(error)) return error.code;
  if (Schema.is(CliConfigError)(error)) return error.code;
  if (Schema.is(CliAuthError)(error)) return error.code;
  if (Schema.is(CliTimeoutError)(error)) return error.code;
  if (Schema.is(CliResultError)(error)) return error.code;
  if (Schema.is(CliMessageLifecycleError)(error))
    return apiErrorGuidance(error)?.reason ?? error.code;
  return apiErrorGuidance(error)?.reason ?? "operational_failure";
};

/** Everything an error says about its input, for recognising an id that failed its shape check. */
const inputProblemText = (error: unknown): string => {
  if (Schema.is(CliError.ShowHelp)(error))
    return error.errors.map(({ message }) => message).join("\n");
  const message = Predicate.isObject(error) && "message" in error ? String(error.message) : "";
  const fields = apiErrorGuidance(error)?.details.fields;
  return Predicate.isObject(fields) ? `${message}\n${JSON.stringify(fields)}` : message;
};

export const processErrorNext = (error: unknown): string | undefined =>
  apiErrorGuidance(error)?.next ??
  (Schema.is(CliUsageError)(error) || Schema.is(CliMessageLifecycleError)(error)
    ? error.next
    : undefined) ??
  idListGuidance(inputProblemText(error));

const apiStatuses: Readonly<Record<string, number>> = {
  ValidationError: 422,
  MalformedRequestError: 400,
  TemplateSourceError: 422,
  AnalyticsQueryError: 400,
  BrandAddressRequiredError: 422,
  FromAddressRequiredError: 422,
  CampaignFooterRequiredError: 422,
  UnauthorizedError: 401,
  ForbiddenError: 403,
  ResourceNotFoundError: 404,
  ConflictError: 409,
  SlugTaken: 409,
  ShareLinkUnavailable: 410,
  TemplateInUseError: 409,
  MailboxSendConflictError: 409,
  MailboxSendRefusedError: 403,
  CursorExpiredError: 410,
  WhatsAppSetupLinkUnavailableError: 410,
  MethodNotAllowedError: 405,
  UpgradeRequiredError: 426,
  RateLimitedError: 429,
  PaymentRequiredError: 402,
  FlagDisabledError: 403,
  OnboardingReviewRequiredError: 403,
  BillingProviderError: 502,
  DeliveryUnavailableError: 503,
  ServiceUnavailableError: 503,
  SenderNotReadyError: 503,
  EmailChannelError: 502,
  SmsChannelError: 502,
  WhatsAppChannelError: 502,
  CredentialsError: 500,
  NotImplementedError: 501,
  UnknownStatusError: 400,
  WhatsAppServiceWindowClosedError: 422,
  WhatsAppFlowRefusedError: 422,
  InternalError: 500,
  ExternalServiceError: 502,
  GatewayTimeoutError: 504,
};

/** What to do about a conflict over a template project's state, by the conflict's code. */
const projectConflictNext: Readonly<Record<string, string>> = {
  project_archived:
    "Restore the project with samva templates projects restore before changing it. samva templates projects get shows its lifecycleVersion.",
  archive_deferred:
    "Run samva templates projects archive-preview to see what to finish, then archive again. Nothing was discarded.",
  lifecycle_changed:
    "Read the project again with samva templates projects get and pass its current lifecycleVersion.",
  transfer_changed:
    "Preview the move again with samva templates transfer preview and pass its new previewToken. Nothing moved.",
  transfer_blocked:
    "Run samva templates transfer preview to see what stops the move. samva templates transfer get shows an unfinished one.",
};

export type ApiErrorGuidance = typeof ApiErrorGuidanceSchema.Type;

/**
 * A 5xx the operation does not declare carries no Samva error body: a gateway or the runtime
 * answered, not the handler. The handler may already have committed the request.
 */
const undeclaredServerStatus = (error: unknown): number | undefined => {
  if (!HttpClientError.isHttpClientError(error)) return;
  if (error.reason._tag !== "DecodeError" || error.reason.description !== "undeclared status code")
    return;
  const status = error.response?.status;
  return status !== undefined && status >= 500 ? status : undefined;
};

const responseRequestId = (error: unknown): string | undefined =>
  Predicate.hasProperty(error, "requestId") &&
  typeof error.requestId === "string" &&
  /^req_[a-zA-Z0-9_-]+$/.test(error.requestId)
    ? error.requestId
    : undefined;

export const apiErrorGuidance = (error: unknown): ApiErrorGuidance | undefined => {
  if (
    (Schema.is(SamvaCliError)(error) || Schema.is(CliMessageLifecycleError)(error)) &&
    error.api !== undefined
  ) {
    return error.api;
  }
  const undeclared = undeclaredServerStatus(error);
  if (undeclared !== undefined) {
    const requestId = responseRequestId(error);
    return {
      reason: "unexpected_status",
      status: undeclared,
      details: requestId === undefined ? {} : { requestId },
      next: "Samva may have applied the request before this answer. Read or list the resource to check before retrying.",
    };
  }
  if (!Predicate.isObject(error) || !("_tag" in error) || typeof error._tag !== "string") return;
  const status =
    (Schema.isSchema(error.constructor)
      ? SchemaAST.resolveAt<number>("httpApiStatus")(error.constructor.ast)
      : undefined) ?? apiStatuses[error._tag];
  if (status === undefined) return;
  const details = Object.fromEntries(
    Object.entries(error).filter(
      ([key]) =>
        !["_tag", "message", "name", "stack", "cause"].includes(key) &&
        !key.startsWith("_") &&
        // Compiler findings are public recovery data; runtime diagnostics can contain secrets.
        (!key.startsWith("diagnostic") ||
          (error._tag === "TemplateSourceError" && key === "diagnostics")),
    ),
  );
  if (error._tag === "MailboxSendConflictError" || error._tag === "MailboxSendRefusedError") {
    const receipt = Schema.encodeUnknownOption(MailboxSendReceipt)(details.receipt).pipe(
      Option.orElse(() =>
        Schema.decodeUnknownOption(Schema.toEncoded(MailboxSendReceipt))(details.receipt),
      ),
    );
    delete details.receipt;
    if (Option.isSome(receipt)) details.receipt = receipt.value;
  }
  let next: string | undefined;
  switch (error._tag) {
    case "ValidationError":
    case "AnalyticsQueryError": {
      const list = idListGuidance(JSON.stringify(details.fields ?? ""));
      next =
        list === undefined
          ? "Fix the listed fields before retrying."
          : `Fix the listed fields before retrying; ${list} shows valid ids.`;
      break;
    }
    case "MalformedRequestError":
      next =
        "Send only the fields the operation declares. `details.fields` names each unexpected one and the declared fields.";
      break;
    case "ShareLinkUnavailable":
      next = "Use an available share link; the owner may have renamed or deleted this one.";
      break;
    case "SlugTaken":
      next = "Choose another share link slug; details.suggestion is an available alternative.";
      break;
    case "TemplateInUseError":
      next = "Remove the listed references before deleting the template or project.";
      break;
    case "TemplateSourceError":
      next =
        typeof details.revision === "string"
          ? "Reload the template workspace at the returned revision, fix the source at the listed diagnostics, then save again."
          : "Fix the template source at the listed diagnostics, then save again.";
      break;
    case "UnauthorizedError":
      next = "Run samva login, or set SAMVA_API_KEY to an active key.";
      break;
    case "ForbiddenError":
      next =
        "Follow the next step the message ends with. A missing permission needs a key that holds it; a person-only operation or a policy refusal needs a person signed in with samva login, not a broader key.";
      break;
    case "RateLimitedError":
    case "ServiceUnavailableError":
      next =
        typeof details.retryAfterSeconds === "number"
          ? `Wait ${details.retryAfterSeconds} seconds before retrying.`
          : "Wait a moment before retrying.";
      break;
    case "SenderNotReadyError":
      next =
        typeof details.retryAfterSeconds === "number"
          ? `Wait ${details.retryAfterSeconds} seconds before retrying.`
          : "Wait for the sending identity to be ready before retrying.";
      break;
    case "FromAddressRequiredError": {
      const addresses = Array.isArray(details.addresses) ? details.addresses : [];
      next =
        addresses.length > 0
          ? `Pass --from ${String(addresses[0])}${addresses.length > 1 ? `, or another of: ${addresses.join(", ")}` : ""}; or run samva email senders set-default.`
          : Array.isArray(details.verifiedDomains) && details.verifiedDomains.length > 0
            ? `Pass --from with an address on ${details.verifiedDomains.join(", ")}, or add a sender there and run samva email senders set-default.`
            : "Follow the next step in the message. samva org current lists your Samva addresses, which need no DNS setup.";
      break;
    }
    case "CursorExpiredError":
      next = "Read current state from the API, then retry without the cursor.";
      break;
    case "ResourceNotFoundError":
      // An id that does not exist and one a mailbox keeps private answer alike, so the step does too.
      next =
        details.resource === "Message" || details.resource === "EmailMessage"
          ? "Run samva messages list to find a valid id. For a mailbox message, use samva mailboxes read <mailbox-id> <message-id>."
          : "List the resource to find a valid id before retrying.";
      break;
    case "OnboardingReviewRequiredError":
      next = `${onboardingReviewNextStep(details.nextAction)} Run samva email review status to follow the review.`;
      break;
    case "PaymentRequiredError":
      next = "Review your plan and limits in the dashboard billing page.";
      break;
    case "FlagDisabledError":
      next = "Use an enabled feature for this organization.";
      break;
    case "BrandAddressRequiredError":
    case "CampaignFooterRequiredError":
      next = "Fix the brand footer as the API message describes before retrying.";
      break;
    case "MailboxSendConflictError":
    case "MailboxSendRefusedError":
      next =
        "Read the original action with samva mailboxes actions get; preserve its action ID and send key. Accepted email cannot be withdrawn; uncertain work requires reconciliation. Never create a replacement key as recovery.";
      break;
    case "WhatsAppServiceWindowClosedError":
      next =
        "Free-form WhatsApp text needs the customer's open 24-hour service window. Send an approved template instead: --template <templateId> with --data.";
      break;
    case "ConflictError":
      if (details.resource !== "Message")
        next =
          projectConflictNext[String(details.code)] ??
          "Read the resource and resolve the conflict before retrying.";
      break;
    default:
      next = "Retry once; if it still fails, run samva feedback send and name the command.";
  }
  const requestId = responseRequestId(error);
  if (next === undefined && requestId !== undefined) next = `samva logs show ${requestId}`;
  return { reason: error._tag, status, details, next };
};

/** Preserve the API's recovery fields across command-specific failure handling. */
export const toCliApiError = (
  prefix: string,
  error: unknown,
  details?: Readonly<Record<string, unknown>>,
): SamvaCliError =>
  new SamvaCliError({
    message: formatApiError(prefix, error),
    api: apiErrorGuidance(error),
    details,
  });

export const formatApiError = (prefix: string, error: unknown): string => {
  const undeclared = undeclaredServerStatus(error);
  if (undeclared !== undefined) {
    const requestId = responseRequestId(error);
    return `${prefix}: Samva is temporarily unavailable (HTTP ${undeclared}), and the request may still have been applied.${requestId === undefined ? "" : `\nrequest: ${requestId}`}`;
  }
  if (
    Predicate.isObject(error) &&
    "message" in error &&
    typeof error.message === "string" &&
    error.message.length > 0
  ) {
    return apiErrorGuidance(error) === undefined ? `${prefix}: ${error.message}` : error.message;
  }
  return prefix;
};

export const formatErrorDetails = (error: unknown): string => {
  const api = apiErrorGuidance(error);
  const fields = api?.details.fields;
  const fieldDetails = Predicate.isObject(fields)
    ? Object.entries(fields)
        .map(
          ([path, issue]) =>
            `\n  ${path}: ${Array.isArray(issue) ? issue.join("; ") : String(issue)}`,
        )
        .join("")
    : "";
  if (api?.reason === "TemplateInUseError") {
    const references = Schema.decodeUnknownSync(
      Schema.Array(Schema.Struct({ kind: Schema.String, id: Schema.String })),
    )(api.details.references);
    return fieldDetails + references.map(({ kind, id }) => `\n  ${kind}: ${id}`).join("");
  }
  if (api?.reason === "WhatsAppFlowRefusedError") {
    const code = api.details.providerCode;
    return typeof code === "string"
      ? `${fieldDetails}\n  WhatsApp error code: ${code}`
      : fieldDetails;
  }
  if (api?.reason !== "TemplateSourceError") return fieldDetails;
  const diagnostics = Schema.decodeUnknownSync(TemplateSourceError.fields.diagnostics)(
    api.details.diagnostics,
  );
  return (
    fieldDetails +
    diagnostics
      .map(({ origins, ...diagnostic }) => {
        const origin = origins[0];
        const finding = formatReportedDiagnostic({
          ...diagnostic,
          file: origin?.fileName ?? "Template source",
          line: origin?.lineNumber,
          column: origin?.columnNumber,
        });
        return `\n  ${finding}${origins
          .slice(1)
          .map((at) => `\n    via ${at.fileName}:${at.lineNumber}:${at.columnNumber}`)
          .join("")}`;
      })
      .join("")
  );
};

export const getConflictError = (error: unknown): ConflictError | undefined =>
  Schema.is(ConflictError)(error) ? error : undefined;
