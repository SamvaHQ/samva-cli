import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { processErrorCode, processErrorNext } from "../src/errors";
import { checkMailReferenceApiKeyOrg, parseMailReference } from "../src/lib/mail-reference";

const orgSlug = "arya-labs";
const mailboxId = "mbx_0123456789abcdef";
const threadId = "thread_0123456789abcdef";
const messageId = "msg_0123456789abcdef";
const threadPath = `/mail/${orgSlug}/${mailboxId}?thread=${threadId}`;
const threadLink = `https://samva.dev${threadPath}`;

describe("mail references", () => {
  it.each([
    `https://mail.samva.dev/${orgSlug}/${mailboxId}?thread=${threadId}`,
    threadLink,
    `https://samva.dev/mail?org=${orgSlug}&mailbox=${mailboxId}&thread=${threadId}`,
    `https://samva.email/${orgSlug}/mailbox/${mailboxId}?thread=${threadId}`,
  ])("keeps the organization from %s", (link) => {
    expect(Effect.runSync(parseMailReference(link))).toEqual({ orgSlug, mailboxId, threadId });
  });

  it("accepts thread links from the configured local Mail and web origins", () => {
    const origins = {
      web: "https://mail-links.samva.localhost:1355",
      mail: "https://mail-links.mail.samva.localhost:1355",
    };
    for (const link of [
      `${origins.mail}/${orgSlug}/${mailboxId}?thread=${threadId}`,
      origins.web + threadPath,
    ])
      expect(Effect.runSync(parseMailReference(link, undefined, origins))).toEqual({
        orgSlug,
        mailboxId,
        threadId,
      });
  });

  it("distinguishes thread IDs and message IDs without choosing an organization", () => {
    expect(Effect.runSync(parseMailReference(mailboxId, threadId))).toEqual({
      mailboxId,
      threadId,
    });
    expect(Effect.runSync(parseMailReference(mailboxId, messageId))).toEqual({
      mailboxId,
      messageId,
    });
  });

  it.each([threadId, messageId])("offers both recovery paths for a bare ID (%s)", (id) => {
    const error = Effect.runSync(Effect.flip(parseMailReference(id)));
    expect(processErrorCode(error)).toBe(2);
    expect(processErrorNext(error)).toContain("Samva Mail thread link");
    expect(processErrorNext(error)).toContain("samva mailboxes list");
  });

  it.each([
    [`https://samva.dev/mail/${orgSlug}/${mailboxId}`],
    [`https://samva.dev/mail/${orgSlug}?thread=${threadId}`],
    [`https://example.com${threadPath}`],
    [threadLink, messageId],
    [mailboxId, mailboxId],
    ["mailbox-slug", messageId],
  ])("rejects an incomplete or invalid reference (%s)", (first, second) => {
    const error = Effect.runSync(Effect.flip(parseMailReference(first, second)));
    expect(error.code).toBe("invalid_mail_reference");
  });

  it("allows the key's own organization and references made of IDs", () => {
    Effect.runSync(
      parseMailReference(threadLink).pipe(
        Effect.flatMap((reference) => checkMailReferenceApiKeyOrg(reference, orgSlug)),
      ),
    );
    Effect.runSync(
      parseMailReference(mailboxId, messageId).pipe(
        Effect.flatMap((reference) => checkMailReferenceApiKeyOrg(reference, orgSlug)),
      ),
    );
  });

  it("names both organizations when the link disagrees with the API key", () => {
    const reference = Effect.runSync(parseMailReference(threadLink));
    const error = Effect.runSync(Effect.flip(checkMailReferenceApiKeyOrg(reference, "kleford")));
    expect(processErrorCode(error)).toBe(4);
    expect(error.code).toBe("api_key_org_mismatch");
    expect(error.message).toContain(orgSlug);
    expect(error.message).toContain("kleford");
    expect(error.message).toContain("samva login");
  });
});
