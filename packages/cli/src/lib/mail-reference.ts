import { type MailLinkOrigins, parseMailLink } from "@samva/core/mailboxes/link";
import { MailboxId, MailboxThreadId, MessageId } from "@samva/core/shared/base";
import { APP_URLS, rewritePortlessAppUrl } from "@samva/core/shared/config";
import { Effect, Schema } from "effect";
import * as Argument from "effect/cli/Argument";
import * as Whoami from "samva/effect/whoami";

import {
  configuredApiUrl,
  resolveExecutionContextForOrg,
  type ExecutionContext,
} from "../config/store";
import { CliAuthError, CliUsageError, toCliApiError } from "../errors";
import { getClientProviderForContext } from "./client";

export type MailReference = {
  readonly orgSlug?: string;
  readonly mailboxId: MailboxId;
} & (
  | { readonly threadId: MailboxThreadId; readonly messageId?: never }
  | { readonly messageId: MessageId; readonly threadId?: never }
);

const referenceGuidance =
  "Pass a Samva Mail thread link or a mailbox ID followed by the thread or message ID. Find mailbox IDs with `samva mailboxes list`.";

export const mailReferenceArguments = {
  linkOrMailbox: Argument.String("link-or-mailbox-id").pipe(
    Argument.withDescription("Samva Mail thread link or mailbox ID"),
  ),
  resourceId: Argument.String("thread-or-message-id").pipe(
    Argument.withDescription("Thread or message ID when the first argument is a mailbox ID"),
    Argument.optional,
  ),
};

/**
 * The origins Mail links name for the configured API: a local stack's Portless hosts beside its
 * API host, otherwise production's. Links are written for the Mail host (`mail`); older links on
 * the public site (`web`) still parse.
 */
export const mailOrigins = Effect.map(configuredApiUrl, (apiUrl): MailLinkOrigins => {
  const url = URL.parse(apiUrl);
  return url && /^(?:[^.]+\.)?api\.samva\.localhost$/u.test(url.hostname)
    ? {
        web: rewritePortlessAppUrl(url.origin, "api", "web"),
        mail: rewritePortlessAppUrl(url.origin, "api", "mail"),
      }
    : { web: APP_URLS.production.web, mail: APP_URLS.production.mail };
});

export const parseMailReference = (
  linkOrMailboxId: string,
  threadOrMessageId?: string,
  origins?: MailLinkOrigins,
): Effect.Effect<MailReference, CliUsageError> =>
  Effect.gen(function* () {
    if (threadOrMessageId === undefined) {
      const link = parseMailLink(linkOrMailboxId, origins);
      if (link && Schema.is(MailboxId)(link.mailboxId) && Schema.is(MailboxThreadId)(link.threadId))
        return { orgSlug: link.orgSlug, mailboxId: link.mailboxId, threadId: link.threadId };

      return yield* new CliUsageError({
        code: "invalid_mail_reference",
        message: "Expected a Samva Mail thread link or two IDs.",
        next: referenceGuidance,
      });
    }

    if (Schema.is(MailboxId)(linkOrMailboxId)) {
      if (Schema.is(MailboxThreadId)(threadOrMessageId))
        return { mailboxId: linkOrMailboxId, threadId: threadOrMessageId };
      if (Schema.is(MessageId)(threadOrMessageId))
        return { mailboxId: linkOrMailboxId, messageId: threadOrMessageId };
    }

    return yield* new CliUsageError({
      code: "invalid_mail_reference",
      message: "Expected a mailbox ID followed by a thread or message ID.",
      next: referenceGuidance,
    });
  });

export const checkMailReferenceApiKeyOrg = (
  reference: MailReference,
  apiKeyOrgSlug: string,
): Effect.Effect<void, CliAuthError> =>
  reference.orgSlug === undefined || reference.orgSlug === apiKeyOrgSlug
    ? Effect.void
    : Effect.fail(
        new CliAuthError({
          code: "api_key_org_mismatch",
          message: `This mail link belongs to "${reference.orgSlug}". SAMVA_API_KEY is scoped to "${apiKeyOrgSlug}". Use an API key for "${reference.orgSlug}" or sign in with \`samva login\`.`,
        }),
      );

export const mailOrganization = Effect.fnUntraced(function* (context: ExecutionContext) {
  if (context.orgSlug !== undefined) return context.orgSlug;
  const client = yield* getClientProviderForContext(context);
  const { organization } = yield* Whoami.get().pipe(
    client.provide,
    Effect.mapError((error) => toCliApiError("Could not look up the mailbox organization", error)),
  );
  return organization.slug;
});

export const mailExecutionContext = Effect.fnUntraced(function* (reference: MailReference) {
  const context = yield* resolveExecutionContextForOrg(reference.orgSlug);
  if (context.apiKey && reference.orgSlug !== undefined) {
    const orgSlug = yield* mailOrganization(context);
    yield* checkMailReferenceApiKeyOrg(reference, orgSlug);
    return { ...context, orgSlug };
  }
  return context;
});
