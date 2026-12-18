import { formatMailLink } from "@samva/core/mailboxes/link";
import type { MailboxId } from "@samva/core/shared/base";
import { Effect } from "effect";
import * as Mailboxes from "samva/effect/mailboxes";

import type { ExecutionContext } from "../config/store";
import { getClientProviderForContext } from "../lib/client";
import { mailOrganization } from "../lib/mail-reference";
import { mailboxApiError } from "../lib/mailbox-errors";
import { printFields, printJson } from "../lib/output";
import { printRequestPreview } from "../lib/request-preview";

type DraftRequest = Parameters<typeof Mailboxes.createDraft>[0];
type DraftPayload = DraftRequest extends infer Request
  ? Request extends { readonly id: string }
    ? Omit<Request, "id">
    : never
  : never;

const draftPath = (mailboxId: MailboxId) => `/v1/mailboxes/${mailboxId}/drafts`;

export const previewMailboxDraft = (
  mailboxId: MailboxId,
  payload: DraftPayload,
  json: boolean,
  note?: string,
) =>
  json
    ? printJson({ dryRun: true, method: "POST", path: draftPath(mailboxId), payload, note })
    : printRequestPreview("POST", draftPath(mailboxId), payload, note);

export const saveMailboxDraft = Effect.fnUntraced(function* (
  context: ExecutionContext,
  mailUrl: string,
  mailboxId: MailboxId,
  payload: DraftPayload,
  json: boolean,
) {
  const orgSlug = yield* mailOrganization(context);
  const client = yield* getClientProviderForContext(context);
  const draft = yield* Mailboxes.createDraft({ id: mailboxId, ...payload }).pipe(
    client.provide,
    Effect.mapError((error) => mailboxApiError("Could not save draft", error)),
  );
  const url = formatMailLink(mailUrl, {
    orgSlug,
    mailboxId,
    threadId: draft.threadId ?? undefined,
    draftId: draft.id,
  });
  if (json) return yield* printJson({ ...draft, url });
  yield* printFields([
    ["Draft", draft.id],
    ["URL", url],
  ]);
});
