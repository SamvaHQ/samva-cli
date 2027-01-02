## @samva/cli@0.66.0

### See where each webhook attempt was sent

Each attempt in a webhook delivery now has a `destination`, the origin and path the request went to. It stays the same if you later change the endpoint's URL. It is `null` when nothing was sent and for older attempts. `samva webhooks logs` prints it as "sent to".

### Rule-based groups keep their own members

A group with `criteria` now adds and removes people as contacts change, usually within a minute. Each person who joins gets one `contact.joined_group` event. `membershipStatus` says where a group stands. An existing group stays `paused` when updating it would remove people, start a journey or change a scheduled campaign.

Campaigns wait for their groups. If that takes too long, the request returns `409` and you can retry it.

See [Contact groups](https://samva.dev/docs/developers/contact-groups).

### Breaking: a group that a rule uses can't be deleted

`contactGroups.remove` returns `409` while another group's `criteria` reads the group, whether it is hand-picked or rule-based. The message names the groups that use it. Change or delete those rules first, then delete the group. Without this, a rule such as "not in this group" would match everyone.

### Imports from any CSV file show up in import receipts

The dashboard now imports any CSV file and can add people without subscribing them. Those imports appear in the responses you already read:

- `preset` on an import job and in a contact's `importProvenance` can be `csv`.
- `counts.contactOnly` on an import job counts people added without a subscription.

`contacts.planImport` and `contacts.startImport` work as before.

See [Import a reader list](https://samva.dev/docs/channels/email/list-migration).

### Edit designed drafts without losing the design

**Breaking change.** When `bodyKind` is `designed`, replacing `html` or `text` via `mailboxes.updateDraft` requires `replaceBody: true` and `expectedRevision`. To keep the layout, use `mailboxes.getDraftDesign` and `mailboxes.updateDraftDesign`.

`mailboxes.applyDraftTemplate` copies a published template into an empty draft. Later publications leave the draft unchanged. `mailboxes.writeDraft` and `mailboxes.suggestDraftField` suggest a branded message or field text without saving.

Pass `sourceDraft` to `scheduledMessages.create` to track copies with `mailboxes.listDraftScheduledCopies`. A pending copy prevents a second send.

### Move an email to another template project

`templates.previewTransfer` or `samva templates transfer preview` shows what moving one email would do. `templates.transfer` moves it with its id, slug, versions and sends unchanged. If a move is interrupted, read it with `templates.getTransfer` and finish it with `templates.resumeTransfer`.

Upgrade before you move one: earlier versions do not know the new `ConflictError` codes.

### Send a newsletter issue to exactly the people you reviewed

The `digest` from `campaigns.reviewRun` now covers each person an issue would reach and their address. Pass it as `reviewDigest` and scheduling is refused with `review_changed` if anyone joined, left or changed address. A run that changes before a later start pauses for a new review.

After sending starts, nobody is added. Somebody whose address changed is skipped with the new reason `changed_since_review`. Other campaigns work as before.

### Archive a template project and keep it sending

`templates.archiveProject` or `samva templates projects archive` hides a project and refuses edits, publishing and deletion. Its templates keep sending the versions they use. `templates.restoreProject` opens it again. Preview the archive first to see what blocks it.

Templates now include `projectLifecycle`. Upgrade before you archive a project: earlier versions do not know the new `ConflictError` codes.

### Read a teammate's answer before approving a held reply

Approving a held reply with `mailboxes.approveAction` now returns `409` with the code `conversation_answered` when someone on your team has answered the conversation since the reply was proposed. Read the conversation, then pass its newest message as `acknowledgedMessageId`. In the CLI, add `--acknowledge` to `samva mailboxes actions approve`. Approvals where nobody has answered work as before.

### Breaking: rules decide who is in a rule-based group

`contactGroups.addMembers` and `contactGroups.removeMembers` return `400` for a `dynamic` or `smart` group, since its rule would undo the change. Change the contact or the group's `criteria`, or use a hand-picked group. Hand-picked groups stay editable, including one that another group's rule uses.

`contactGroups.create` and `contactGroups.update` return `400` for a rule with an unknown field, an operator that doesn't fit it, or a group that depends on itself.

## @samva/cli@0.65.0

### Follow a decision across conversations

Use a `decision` condition with `mailboxes.createFollowUp` to track a case across conversations. Samva’s AI reads only messages from the parties you name that identify the case. A decision or request for information triggers one alert with a link to the email. Receipts don’t trigger alerts. Tracking ends after 30 days unless you choose another date. The decision’s `outcome` remains in `history` after you close it.

### Update the bundled email authoring tools

The CLI bundles Samva Markup 0.28.0 for template builds and previews.

### Duplicate a template and list its versions

`templates.duplicate` or `samva templates duplicate` copies the published template and its dependencies into a new unpublished project. To copy a draft, pass `expectedRevision`. If the draft has changed, you’ll get `409`.

Use `templates.listPublications` or `samva templates list-publications` to see what was published, newest first.

### Publish and save only what you reviewed

To avoid overwriting newer changes, pass `ifBrand` alongside `ifCurrentPublicationId` to `templates.publish`, `expected` to `brands.update`, and `expectedDefaultId` and `expectedDigest` to `brands.setDefault`. A mismatch returns `409`.

### Track replies to sent email

Use `mailboxes.createFollowUp` or `samva mailboxes follow-ups create` to set a private deadline. Samva keeps checking after you disconnect. Automatic replies don't count. A question asks for your attention. Pass `personalFollowUp` when sending, replying or scheduling a draft.

Use `samva mailboxes follow-ups list`, `get` or `update` to manage follow-ups. See who owes a reply and what Samva checked with `mailboxes.listWaiting` or `samva mailboxes waiting --on me` or `--on them`.

### Use your exact Samva address

**Breaking.** Upgrade before calling Effect’s `Whoami.get()` or reading mailboxes in the CLI.

`GET /v1/whoami` replaces `hostedMailDomain` and `hostedMailDomainSendable` with
`organization.hostedAddresses`. Create a shared mailbox with an `available` address. Send when it is
`sendable`. Your current address works until we move it. Mail isn't forwarded after that.

`samva dev --json` replaces `mailDomain` with `hostedAddress`.

`mailboxAddress` in the SDK and `--mailbox-address` in `samva org invite` are optional. The
response's `mailboxAddress` is `null` when omitted.

### Save a section and use it in other templates

Use `templateSections.create` or `samva template-sections create` to save a draft element with its components, styles and images. `templateSections.insert` copies it beside an element in another draft in the same namespace. Preview changes with `dryRun` or the CLI’s `--plan-only`. Map any missing fields the preview lists or replace them with text. If you lose the response, retry with the same idempotency key. An existing insertion returns `replayed: true` without adding a second copy.

Editing or deleting the original message leaves the saved section intact. Unstyled text inherits the destination’s styling. If Samva can’t preserve a required rule, it refuses the save and explains why.

### Add images with a workspace edit

`templates.patchWorkspace` takes `assets` beside `patches`, so text and the images it shows land in one revision. It only adds a file. To replace one, use `templates.putWorkspaceAsset`.

## @samva/cli@0.64.0

### Decide approval requests in the dashboard

**Breaking change.** Approval requests are decided in the Samva dashboard and are no longer part of the public API.

The SDK removes `approvalRequests`, `samva/effect/approval-requests` and the approval request types. The CLI removes the `samva approval-requests` commands. Delete any calls to them.

### Convert TSX templates to HTML and text

**Breaking change.** [Convert TSX projects](https://samva.dev/docs/sml/authoring-tsx) before rebuilding. Write `email.html`, `whatsapp.html` or `sms.txt`, then update each registered template’s `entryPath` and keep its ID.

Remove `--tsconfig` from CLI scripts. `samva templates build` now writes `schemaVersion: 5`.

In the SDK, read `publication.manifest.compiled?.version`. Older publications can omit it.

Emails can now [validate every field in the sender’s schema](https://samva.dev/docs/sml/variables#schema), set their language per delivery and take colors and borders from the sender.

### Find mailboxes by address and read threads in batches

`mailboxes.listIdentities` finds accessible mailboxes by address or alias. `mailboxes.batchGetThreads` reads up to 10 threads without marking messages read. Inaccessible threads return `notFound` individually.

Pass `includeCoverage` to `mailboxes.listOrganizationThreads` to see which mailboxes were searched or skipped. Folder counts now exclude Spam for API keys and connected agents.

### Preview and restore a newsletter issue

Use `newsletters.issues.versions` to find earlier saves and the versions used in sends, including cancelled runs. `version` reads the Markdown, `renderVersion` previews it with its original layout, and `restore` copies it back into the draft. Scheduled sends, other issues and shared styles stay unchanged. In the CLI, use `samva newsletters issues`.

### Show default values in command help

`--help` now prints the default for flags that have one. For example, `samva templates snapshot --help` shows that `--out` defaults to `.samva/snapshots`.

### Write, test and review an email campaign before you send it

`campaignDrafts` saves an email campaign while you write it, and `prepare` turns it into a campaign without sending.

- `campaigns.preview` and `campaigns.sendTest` accept a draft.
- `campaigns.reviewRun` returns the message, sender and count. Pass its `digest` to `campaigns.scheduleRun` as `reviewDigest`, and nothing is scheduled if something it covers has changed.
- `campaigns.list` and `campaignDrafts.list` accept `search`.
- In the CLI, use `samva campaign-drafts`.

### Test a journey before you publish it

Run `samva journeys simulate` or `journeys.simulate` with sample contacts to see which branches they take and why. The simulation saves nothing and contacts nobody. Use `contact.subscribed` to start a welcome journey when someone confirms a signup for a particular topic. Without another topic on the step or template, those emails follow the signup topic.

## @samva/cli@0.63.1

### Recover a WhatsApp broadcast when scheduling fails

If `samva whatsapp broadcasts create --run` creates a campaign but cannot confirm the run,
the error includes the campaign ID and a command to check its runs. In JSON, read
`details.campaignId`. Retry scheduling with that ID and the original key. Repeating creation
makes another campaign.

## @samva/cli@0.63.0

### Send a service announcement

**Breaking change.** Upgrade first. Effect SDK 0.72 and CLI 0.62 can fail to list campaigns once a service announcement exists.

Check `audience.kind !== "service"` before reading campaign `topicId` or approval review `topic`. In `listRecipients`, `contact` and `contactId` are nullable.

[Service announcements](https://samva.dev/docs/channels/email/service-announcements) reach a fixed list without topic membership. Opt-outs and blocks apply. Email can fill missing contact details.

`policy.pilotSize` (`--pilot-size`) limits the first send. `continuePilot: true` (`--continue-pilot`) releases the remainder. Check `delivery` for each `reference`.

## @samva/cli@0.62.0

### Read why a chat reply failed

A failed WhatsApp or SMS reply in a mailbox conversation now includes a `failureReason` you can show the sender. An email recipient leaves the thread's `undelivered` notice when a later message in the conversation reaches them.

### Read a conversation newest first

Listing a conversation's messages now takes `order`: `desc` returns the newest first, and each next page reaches older messages. It also takes `channel`, to list one channel. Without `order`, messages still come oldest first. Pass a `nextCursor` back with the same `order`.

### Upgrade the CLI for agents on `auto`

**Breaking:** Replace `samva agents continue-on-standard` with `samva agents continue-on-auto`. The old command is gone.

Saved `standard` agents now read as `auto`. On CLI 0.61 and earlier, commands that return an `auto` agent fail.

### A WhatsApp marketing stop no longer blocks replies

If you match consent `source` on `whatsapp_preferences` to find marketing stops, also match `whatsapp_marketing_preference`. These new stops refuse only marketing templates. `CANCEL`, `END`, and `QUIT` no longer opt anyone out of WhatsApp; `STOP`, `STOPALL`, and `UNSUBSCRIBE` still do. SMS and opt-outs already recorded are unchanged.

### Filter mailbox threads by subject, attachment and label name

Thread lists take `subject`, `hasAttachment` and `labelName`. `senders` and `recipient` still match a whole address exactly, and now match part of a name or address too, so `senders: ["acme.com"]` finds everyone at Acme.

### Prevent conflicting draft edits

For conflict detection, pass the draft’s last known `revision` as `expectedRevision` to
`mailboxes.updateDraft` or use `--revision` with `samva mailboxes update-draft`. Stale revisions
return `409` without saving. Updates to drafts in the Outbox always return `409`. Cancel the send first.

Your organization’s rules take precedence. With the current revision, OAuth agents can edit drafts
or change senders without approval. They can also create mailbox labels, remove thread labels and
pause campaigns without approval.

### Match embedded pictures to their files

Mailbox message attachments now include `contentId` when available. Match it to a `cid:` URL in the same message. Files the body never uses return `isInline: false`.

### Add mailbox addresses while catch-all is off

`mailboxes.create`, `mailboxes.createEndpoint` and `organizations.assignPersonalMailbox` now work on
a verified domain with receiving on and catch-all off. The domain starts accepting that one address
and keeps every address it had. This also needs `domains:update`,
including for an address the domain accepts already.

### Retry a send that timed out

Send again with the same idempotency key when a request times out. If the first request stored the
message, you get that message back. If it ended without storing one, the retry sends it. While the
first may still be running, the retry returns `409` with `Retry-After`. Previously such a retry
could be refused for 24 hours.

Email that hits a brief failure before it is handed over is now tried again.

### Threads say which recipients an email did not reach

Mailbox threads now carry `undelivered` when an email the mailbox sent failed or bounced. It names each recipient that was missed, whether the email was handed over at all, and a `reason` to show the sender. Email that is waiting or being retried is not listed, and the field is absent when everything arrived.

### See why a personal mailbox's email was not sent

Mailbox send receipts now include an optional `review` field that shows the status of a personal email
stopped by Samva’s automatic check. `GET /v1/mailboxes/{id}/sending-status` reports whether the mailbox
and its organization can send email and lists stopped emails. Only the signed-in mailbox owner can ask
for a review in Samva Mail, and the review process for shared mailboxes, API sends and campaigns is
unchanged.

### Keep saved recipients when you turn on catch-all

`samva email receiving enable <domain-id> --catch-all` no longer clears the exact addresses you saved
for the domain. They receive again when you turn catch-all off. Pass `--address` to replace them.
Without `--address`, `--dry-run --json` now omits `addresses` instead of printing `[]`.

### `samva dev` keeps indented text in `replyText`

An indented paragraph in a message that answers and quotes nothing is now part of `replyText`, as on the hosted API. It was treated as quoted history before.

### Campaigns wait at a new organization's sending limits

A campaign larger than a new organization's hourly or daily limit now waits and continues by itself
until everyone has been sent to. Previously the recipients over the limit were marked failed. While
it waits, the run is `paused` with `holdReason` set to `starting_limits` and `holdUntil` set to when
it resumes. `capacityWarning` says how long the audience will take when you schedule the run.

### Retry errors from in front of the API

Both clients retry a `429`, `500`, `502`, `503` or `504` that carries no Samva error, such as a
gateway's own page, on reads and idempotent writes. Previously the Promise client retried only the
`504` and the Effect client none.

A retry waits as long as `retryAfterSeconds` or `Retry-After` asks, up to 60 seconds. `isRetryable`
accepts these errors too, so your own policy built on it retries them.

### Domain removal waits for every mailbox address

Removing a sending domain now returns `409` while any mailbox has an address on it, including a
paused mailbox and extra addresses. Previously only active mailboxes were counted. Delete the
mailbox, or give it another address and remove the one on the domain, then remove the domain.

## @samva/cli@0.61.2

### Test email locally without specifying `from`

You can now use `@samva/better-auth` and other libraries that omit `from` with `samva dev`.
Sign-up emails and one-time codes appear in the local inbox from
`Samva Dev <hello@dev.samva.test>`. Previously, Better Auth returned 200 even when the local
server rejected the email with `FromAddressRequiredError`. If you pass `from`, the server
still uses it.

### See which conversations already have a reply waiting

Ask for reply evidence when you list threads across your mailboxes, and each one now carries
`pendingReply` when a reply is already waiting for approval, being sent or unconfirmed. A
conversation needs your reply when `replyEvidence.waitingOn` is `us` and `pendingReply` is absent.
Reply evidence now covers WhatsApp conversations as well as email.

`samva mailboxes all-threads --include-reply-evidence` prints the waiting reply under each
conversation.

## @samva/cli@0.61.1

### Replies to threads you started arrive in the inbox

When someone replies to a thread you started with a send, the thread now moves from `sent` to
`inbox`, so listing `folder: "inbox"` with `unread: true` finds every new reply. The thread still
lists under `folder: "sent"`. In a personal mailbox, a reply also returns a thread you archived,
unless a filter archived it. Threads filed elsewhere stay put, and a thread answered before this
change moves on its next reply.

## @samva/cli@0.61.0

### Choose who answers calls and WhatsApp messages by hour

The new `answering` operations set weekly hours and pick who answers each number in open hours and
after hours. An agent can take messages on calls after hours, and WhatsApp messages can wait for a
person. `preview` returns who would answer at a given moment without calling or sending anything.
Assigning an agent to a number that has answering rules now returns `409` with the code
`answering_rules`.

### `samva email doctor` counts your hosted mail domain

`readyToSend` is now true when an address on your hosted mail domain can send, even without your own
domain. A new `Hosted mail domain` check shows its state and what to do next. When a send has no
usable `from`, the error explains how to send from a hosted address.

### Read call history, missed calls and what needs a follow-up

List every call newest first with its contact, agent, summary and follow-up. Keep only calls that
still need someone, or only missed calls, and search names, numbers, requests and summaries. A call
where the caller asked to be called back, or left a message, shows what they asked for. Missed calls
include the ones no agent could take, with the reason.

### Develop against Samva on your own machine

Run `samva dev` to test your integration without a Samva account. Point the SDK at the URL and key
it prints to send email and WhatsApp messages, check their status, use mailboxes and contacts,
and receive signed webhooks on localhost. Your tests can reply as a recipient or report a bounce
over HTTP. Open the URL in a browser to read each message, its events and its webhook attempts,
deliver a reply or mark an email bounced. The server never delivers email or WhatsApp messages to
recipients. It sends message text to registered webhook URLs, including public URLs. If an operation
is unsupported, the server returns `422` and names the operation.

### Check who answers a number

`whatsapp.getNumberAnswering` and `phoneNumbers.getPhoneNumberAnswering` return who answers a number
now, anything stopping them, and whether a real conversation or call has confirmed it. The CLI adds
`samva whatsapp numbers answering` and `samva phone-numbers answering`. Reading
either sends nothing and returns no customer details.

## @samva/cli@0.60.3

### Update the CLI template parser

`samva templates add` now uses Babel 8.1.9 to read the `defineTemplate` ID from your template file.

### Choose a GPT-Live voice's action model and reasoning effort

Set `voice.actionModel` to choose which model runs actions while the agent speaks.
The default is `gpt-6.3-astra` at `low`. Only GPT-Live voices accept these settings.

- `model` accepts `gpt-6.3-astra`, `gpt-6.2-sol`, `gpt-6.1-terra` or `gpt-6-luna`.
- `effort` accepts `low`, `medium`, `high`, `xhigh` or `max`. Only `gpt-6.1-terra` and `gpt-6-luna` also accept `none`.

## @samva/cli@0.60.2

### Change a saved email draft's sender

Switch a new email draft to another authorized sender with `mailboxes.changeDraftSender` or
`samva mailboxes change-draft-sender`. The draft keeps its ID and content when it moves.
Replies and forwards keep their original sender.

## @samva/cli@0.60.1

### Display contact names

Journey runs, campaign recipients, contact connections and group members now include `label`
in contact summaries. Callers who can read contacts also get `address`. Show `label`, or the
address when `label` is `null` because the name repeats the address or external ID.
`listSubscriptions` includes the same `contact` summary for topic subscriptions. The CLI
displays contacts the same way.

## @samva/cli@0.60.0

### See who owes a reply and draft a follow-up

Use `includeReplyEvidence` on `listOrganizationThreads` or run
`samva mailboxes all-threads --include-reply-evidence`. For an unanswered email you sent, pass
`followUp` with the thread version and a request key to `createDraft`. Samva addresses the draft
to the original recipient. To send it, supply the reviewed `draftRevision` and an idempotency key.
If a reply arrives first, Samva blocks the send.

## @samva/cli@0.59.0

### Correlate Journey deliveries with your own records

`events.create` and batch accept an optional opaque `correlationRef` (1 to 128 characters, no
personal data). It never deduplicates events or affects enrollment. The run it starts reports
`trigger.correlationRef`, and that run's message webhooks, including `message.outcome`, carry
`data.journey` with `journeyId`, `runId`, `nodeId`, `triggerEventId`, `enrollmentKey` and the
reference from the first event. `samva events send` prints it.

### Update the CLI template parser

`samva templates add` now uses Babel 8.1.7 to read the `defineTemplate` ID from your template file.

### Read a WhatsApp signup's status by its session

Save `sessionId` before calling `completeSignupSession`, which returns `202` with that ID.
In the `getSignupSessionStatus` path, replace `signupId` with `sessionId`. If you lose the response,
check the status. Retrying completion returns `409`. If the status is `unconfirmed`, WhatsApp
hasn’t confirmed registration. Check the number before signing up again.

## @samva/cli@0.58.0

### Require a WhatsApp category for a journey step

Set `expectedCategory: "utility"` in a `send_whatsapp` step's `config` to keep a reminder from
sending if WhatsApp changes its category. You can set this independently of `pinnedRegistration`.
Omit the field to keep the existing behavior.

## @samva/cli@0.57.1

### Add the meeting invite commands

Use `samva mailboxes rsvp` with `--response accepted|tentative|declined` to answer an invite.
Use `samva mailboxes invites` to list the invites a mailbox has received.

### Set a shared default sender on a new namespace right away

`setDefaultSender` saves a shared default for a new namespace while setup is pending and returns
`sendable: false`. Until setup completes, sends return the retryable `SenderNotReadyError` with
the wait in `retryAfterSeconds` and the `Retry-After` header. The result type gains `sendable`, and
`SenderNotReadyError` leaves the `setDefaultSender` error union.

## @samva/cli@0.57.0

### Answer one occurrence of a recurring invite

`rsvp` (`samva mailboxes rsvp`) accepts an optional `occurrence`. Pass the invite's value as
received. `null` answers the series, a date-time answers that changed occurrence, and omitting it
answers the message's `invite`. `listInvites` (`samva mailboxes invites`) lists the series and each
changed occurrence in the message separately.

### Keep the latest notice in Mail

Add `{"keepLatest": true}` to a live Mail filter to keep the newest matching notice from an
authenticated sender in your inbox. Older notices with the same normalized subject go to Done for
you in shared mailboxes or Archive in personal mailboxes. Preview shows example groups per mailbox.

`listThreadFilterApplications` reports whether the latest notice stayed in view and how many older
conversations moved. `getThread` reports `currentFiling` and links to the newer conversation when
accessible. **Not this one** restores a conversation while the filter still owns its filing.

### Mail filters forward

Set a Mail filter's `then` to `{"forward": "oncall@example.com"}` to forward new matches from its
mailbox as the filter owner, under their approval rules. Specify `mailboxId`, use the arrival
trigger, and allow one forward and up to 32 descriptions across `when` and `unless`. An organization
can enable up to 20 forwarding filters.

Only the owner, signed in to Samva or the Samva CLI, can enable forwarding by saving the filter or
calling `turnOnFilter` (`samva mailboxes filters turn-on`). Forwards saved by API keys, agents, or
imports stay off. A key gets `403` (`forward_consent_required`) if it tries to enable or widen a
forward. Keys can narrow forwarding, including with **Not this one**.

Automatic email is never forwarded. A filter can forward at most 50 emails per rolling 24 hours,
including forwards awaiting approval, which never expire. Its `forwarding` view shows
`consented`, `limit`, `occupied`, `held`, and `freesAt`.

Turning off or deleting a filter, changing its match conditions or destination, or choosing
**Not this one** withdraws pending forwards. Approving a withdrawn forward returns `409`
(`forward_withdrawn`). Approving with edits returns `409` (`forward_not_editable`).

`listThreadFilterApplications` (`samva mailboxes filters applications`) returns `forwards` with
`to`, `status` (`queued`, `held`, `sending`, `sent`, `failed`, `uncertain`, `not_forwarded`, or
`handled_elsewhere`), and any `reason`, `actionId`, and `at`.

### Meeting invites and RSVP

A mailbox message with a meeting invitation (iMIP) from an authenticated organizer carries an
`invite` with the time, organizer, guests, state (`current`, `updated`, or `cancelled`), and
`reply` address. `listInvites` (`samva mailboxes invites`) lists actionable upcoming invites
soonest first.

`rsvp` (`samva mailboxes rsvp`) accepts `accepted`, `tentative`, or `declined`. It sends the
organizer an iTIP REPLY under the usual approval rules and screening, and returns a send receipt.
The answer is recorded when accepted for sending and appears as `inviteAnswer` in the send snapshot.

## @samva/cli@0.56.0

### Unsubscribe answers pending while another request runs

`unsubscribeThread` (`samva mailboxes thread-unsubscribe`) runs one unsubscribe at a time for each
sender in a mailbox. A one-click or email request made while another request for the same sender is
in progress now returns `state: "pending"` instead of a 409 conflict, and contacts no one: a pending
one-click carries `status: null`, and a pending email carries no `actionId`. Read the thread's
`unsubscribed` flag, or repeat the request, to learn how the other attempt ended. A page link is
returned as before.

### Build the CLI on Effect 4.2

The `samva` CLI now bundles Effect 4.2. Commands, flags, and output are unchanged.

### Mail filter previews count certain matches

`previewFilter` (`samva mailboxes filters preview`) and the preview in `draftFilter` return
`matchCount`, the conversations the filter changes for certain, beside `candidateCount`, which
also holds the ones a description or a list ID still being read from older mail leaves undecided.

### Mail filters that leave less to read

A Mail filter takes two new parts. `unless` holds exceptions that keep matching mail in the inbox,
and a filter application records why it kept one. A filter acts on whole conversations, so mail it
kept, or whose exception went unanswered, keeps that filter off the rest of its conversation; in a
personal mailbox, kept mail arriving in a conversation the filter archived brings it back to the
inbox. The `bundle` action gathers filed mail under one name: `listBundles` (`samva mailboxes
filters bundles list`) counts what arrived since you last opened each bundle and returns a
`cursor`, `openBundle` (`samva mailboxes filters bundles open --cursor`) starts the count over for
what that listing counted, and the thread list takes a `bundle` filter. "Not this one" adds the sender to the filter's `unless`. A proposed filter
(`proposeFilter`) carries `unless` too, and accepting it keeps the exceptions; a proposal with a
field the rule does not take is refused.

**Breaking.** `correctFilterApplication` (`samva mailboxes filters correct --application-id`) takes the ID of the
application the reader was shown, which `listThreadFilterApplications` now returns, and leaves out
the sender of the email that application ran on. It answers with a correction receipt, the same
one on a retry. `undoFilterCorrection` (`samva mailboxes filters undo-correction`) takes a
correction back in one step, restoring the filter's earlier `unless` and conflicting when the
filter was edited since. It replaces `withdrawFilterCorrection` (`samva mailboxes filters
withdraw-correction`), and the receipt carries `previousUnless` in place of `previousWhen`.

### Mail filter previews count what the exception keeps

`previewFilter` (`samva mailboxes filters preview`), `previewSavedFilter` (`samva mailboxes filters
preview-edit`) and the preview in `draftFilter` return `exceptedCount`: the conversations the rule
may match that its own `unless` keeps for certain. An `unless` with a description, or on a list ID
still being read, is judged only for sampled conversations, so those stay among the candidates.
With an `unless`, `protectedCount` also counts a held conversation whose newest email meets it.

## @samva/cli@0.55.0

### Read WhatsApp's flow refusals from fields

**Breaking.** When WhatsApp refuses to create or publish a flow, `POST /v1/whatsapp/flows/{id}/registrations`
answers `422` with a `WhatsAppFlowRefusedError` instead of a `ValidationError`. Read `providerCode`
for WhatsApp's error code, such as `139000`, and `validationErrors` for its validator findings. The
message no longer ends with `(error <code>)`. The CLI prints the code on its own line.

### Withdraw a Mail filter correction

Use `withdrawFilterCorrection` (`samva mailboxes filters withdraw-correction`) with the
`correctedAt` returned by `correctFilterApplication` to undo a "Not this one" correction.
Mail removes it from `listFilterHealth` and stops using it to exclude filter suggestions.
To widen the filter again, pass the correction's `previousWhen` to `updateFilter`.

### Unsubscribe from a mailbox conversation

Use `mailboxes.unsubscribeThread` or `samva mailboxes thread-unsubscribe` to unsubscribe from a
sender. Samva uses verified one-click unsubscribe when available, asks for confirmation before
sending an unsubscribe email, or returns the sender's unsubscribe page. Thread details show
the available method and whether the mailbox has already unsubscribed.

## @samva/cli@0.54.0

### Manage WhatsApp accounts and numbers separately

**Breaking.** Refresh saved WhatsApp IDs. Read numbers (`wanum_…`) with
`listNumbers` and `getNumber`, and accounts (`waacct_…`) with `listAccounts` and `getAccount`.
`samva whatsapp numbers list` replaces `samva whatsapp status`;
`set-default` and `release` move under
`samva whatsapp numbers` and take a number ID. Journey and campaign senders take `numberId`, defaulting to the organization's number; flow and template registrations take
`accountId`. Webhooks carry `accountId` and `numberId` on `whatsapp.number.*`, add
`whatsapp.account.*`, and WhatsApp `message.failed` reports Samva failure codes.

### Mail filter suggestions, trials, and Gmail import

Agents and restricted keys propose filters with `proposeFilter`; members accept
(`acceptFilterSuggestion`) or dismiss (`dismissFilterSuggestion`) them.
An accepted filter runs as a trial that records `wouldApply` without changing mail.
`turnOnFilter` (`samva mailboxes filters turn-on`) makes it live, and `listFilterCatches`
(`samva mailboxes filters caught`) lists what it caught. `listFilterHealth` and
`correctFilterApplication` report and narrow filters. `previewGmailFilterImport` and
`importGmailFilters` (`samva mailboxes filters gmail`) bring filters over from a Gmail export.

### Connect WhatsApp numbers through signup sessions

**Breaking.** `connectBusinessAccount` is gone. Start signup with `createSignupSession`, finish it
with `completeSignupSession`, which answers `202` with a `signupId`, and poll
`getSignupSessionStatus` until the number connects or the signup fails with a recovery code.
Number operations are renamed: `updateNumber`, `releaseNumber`, `setDefaultNumber`,
`syncNumberStatus`, and `disconnectNumber` replace their business-account forms. Setup links
follow the same flow.

## @samva/cli@0.53.0

### Enquiry agents, team notes, and booking windows

Agents accept `setupJob: "enquiry"` (`samva agents create --setup-job enquiry`) for qualifying
enquiries and booking consultations. Mailbox actions can have kind `noteForTeam`, with the
note's text in `notePreview`, and agent guards include `bookingWindow`.

### Integration removal runs in the background

Breaking: `DELETE /v1/integrations/{id}` (`integrations.remove`, `samva integrations remove`)
now returns `202` with `status: "removing"` instead of `200` with `deleted: true`, and no longer
returns `409`. No agent or contact can use it from that moment; its contact accounts disconnect in the
background, then it is deleted. Until then it reads with status `removing`. Code that checked
`deleted` should check `status` instead.

## @samva/cli@0.52.2

### Draft and apply Mail filters

Use the TypeScript SDK's mailbox filter methods or `samva mailboxes filters` to draft
a rule from example conversations, preview what it matches, and save it. Apply a
saved filter to existing email, check the run's progress, or undo its changes. List a
conversation's filter applications to see what a reader's filters did to it.

## @samva/cli@0.52.1

### Refresh the CLI template parser

Update the parser bundled with CLI template commands.

## @samva/cli@0.52.0

### Remove the Shopify integration and post-delivery check-in recipe

**Breaking.** Remove calls to the Shopify integration, order lookups, and check-in recipe
operations, including the Shopify recipe commands under `samva journeys`. To enroll a journey
from your own integration, record a custom contact event and configure `event_property`
enrollment. Email and WhatsApp steps can still bind values from that event.

For new agents, replace `setupJob: "store"` or `--setup-job store` with `support` or `booking`.
Agent reads can still return `store` for existing agents.

## @samva/cli@0.51.1

### Correct the bundled agent guides

The `AGENTS.md` shipped in `@samva/cli` now names the real `samva whatsapp status` paging flags,
`--limit` and `--cursor`, and its `--json` page shape, `{items, nextCursor}`. The `AGENTS.md`
shipped in `samva` no longer carries Samva-internal code generation instructions.

### Command help states each command's result shape and refusals

Use `samva <command> --help` or `--help --json` to look up a command’s output shape, flags,
and refusal codes. Help now covers paging and results for email, webhooks, WhatsApp, API keys,
mailbox imports and events, templates, and newsletter domains. The bundled `AGENTS.md` covers
cross-command behavior such as write conflicts, approvals, publishing, and packaging.

## @samva/cli@0.51.0

### Filter more lists from the terminal

`samva messages list` takes `--namespace`. `samva conversations list` takes `--status`,
`--channel`, `--contact-id`, `--mailbox-id`, `--after`, and `--before`. `samva templates list`
takes `--category`, `--channel`, `--status`, `--search`, and `--project-id`. `samva webhooks list`
takes `--search` and `--status`.

## @samva/cli@0.50.0

### Read mail and save reply drafts from the terminal

Pass a Samva Mail thread link to `samva mailboxes read` to read the conversation in its organization.
Add `--web` to open it in Samva Mail. Use `samva mailboxes reply --draft` or
`samva mailboxes send --draft` to save a draft and get a link for review.

`samva org use <slug> --here` pins the organization for a folder and its subfolders.
`samva org current` and `samva profile show` show the source of the active organization.
Dry runs for API operations and mail drafts now show the request body.

## @samva/cli@0.49.6

### Load a mailbox thread in one request

Use `samva.mailboxes.getThreadReader({ id, threadId })` or
`samva mailboxes get-thread-reader <mailbox-id> <thread-id> --json` to read thread details,
message bodies, notes, and actions, including pending approvals. Each collection includes a
cursor when more entries are available.

## @samva/cli@0.49.5

### Show JSON payload fields in CLI help

The `--data` description lists the payload's top-level fields. For example,
`samva templates render-publication` shows `{data, locale, timeZone}`.

### Recover template publishes after a timeout

`samva templates publish` and the TypeScript SDK retry interrupted publish requests with the same
idempotency key. If the first request succeeded, the retry returns its original publication receipt.

## @samva/cli@0.49.4

### Choose the sending WhatsApp number from the CLI

Pass `--from +14155550124` to `samva whatsapp send` to send from a connected number in its
namespace. Use `--conversation` or `--contact` with resources in the same namespace.

## @samva/cli@0.49.3

### Remove link underlines in more email clients

The CLI bundles `@samva/markup` 0.24.1. A link styled `no-underline` now renders as
`text-decoration: none`, the form every email client honors, so `samva templates render` and
local previews show the link without an underline.

## @samva/cli@0.49.2

### Fix mobile layout and color schemes in template snapshots

`samva templates snapshot --viewport mobile` renders the email in a 390px phone viewport so
responsive templates reflow before capture. The filename's light or dark suffix matches the
color scheme used for the screenshot.

## @samva/cli@0.49.1

### Reply on WhatsApp in a namespace's conversation

`samva whatsapp send` takes `--conversation <conv_…>` to record the send in a conversation, and `--contact <contact_…>` as the recipient instead of `--to`. The send runs in that conversation's or contact's namespace and leaves from that namespace's default number. An organization whose only WhatsApp number sits in a namespace can now reply from the CLI with an organization key: before, `--to` alone failed with "No active default WhatsApp business account configured".

## @samva/cli@0.49.0

### International phone number display

Phone number inventory, search results, and WhatsApp and SMS mailbox endpoints include an internationally formatted number for display alongside the E.164 value. The CLI shows formatted numbers in WhatsApp status and mailbox endpoint summaries. JSON responses carry both forms.

### Topic lists are paged

**Breaking:** `client.topics.list` and `GET /v1/topics` return one page of topics (20 by default,
up to 100 with `limit`) with a `nextCursor`, instead of every topic. Pass `nextCursor` back as
`cursor` with the same `namespaceId` until it is `null`. In the CLI, `samva topics list` shows
one page; use `samva topics list --all --jsonl` to stream every topic.

Topic limits now apply per namespace: each namespace, and the organization level, can hold up to
200 topics, within an organization-wide ceiling of 20,000.

### Contact names on runs and connections

Journey runs, campaign recipients, and contact connections include a nullable `contact` summary alongside `contactId`. For a merged contact, the summary identifies the surviving contact. The CLI shows the contact name alongside the ID in journey run, campaign recipient, and contact connection output.

### Release a WhatsApp number to another organization

Use `samva whatsapp release` or the SDK's WhatsApp release operation to let another Samva organization claim a disconnected number. The recipient completes Embedded Signup for the same WhatsApp business account and phone number. The original organization keeps its message and template registration history.

### Track WhatsApp number setup

Subscribe to `whatsapp.number.updated` to learn when Samva verifies a number or setup needs attention. Samva retries setup after signup and after Meta reinstates a suspended business account. A deleted template's historical registration now includes `targetReleasedAt` once its name and language are free to submit again.

## @samva/cli@0.48.0

### Search and order phone numbers

Use `client.phoneNumbers` or `samva phone-numbers` to search for US phone numbers,
order one into your organization or namespace, and check its status before using it.
Both surfaces also list and release held numbers.
Move a number between namespaces with the `phoneNumber` resource type, or use `--phone-number`
with `samva namespaces assign` and `samva namespaces unassign`.

### Monthly billing for phone numbers

Phone number search returns Samva’s monthly price. An order requires a payment method
and starts billing when the number becomes active. Releasing the number removes it
from recurring usage. Use `organizations.getUsage` or `samva org usage` to see the
current held-number count.

## @samva/cli@0.47.1

### Edit sender names and Reply-To addresses

Update an email sender without re-verifying its address with `email.updateSender` or
`samva email senders update`. The sender’s Reply-To overrides the domain and organization
defaults. Template and request values take precedence.

### Read deliverability insights for a sending domain

Organizations with the Deliverability Insights add-on can read delivery, bounce, and complaint
rates by mailbox provider, plus Samva-tracked opens and clicks and recommendations for the
domain.

### Register email and WhatsApp templates in one project

`samva templates add` registers local entries using their declared channel. SDK callers can pass
`channel` to `templates.addEntry` when the source is still local. Samva checks the channel against
the project source when available and against the saved commit at publication.

### Read estimated WhatsApp cost per delivery

Message delivery responses report the rate category alongside the amount and currency of the
WhatsApp estimate. WhatsApp send and delivery status webhooks carry
`data.estimatedProviderCost`, including zero-cost deliveries.

WhatsApp integrations should use `data.estimatedProviderCost` in place of `data.cost`.
SMS webhooks still expose `data.cost` when Telnyx reports it.

### Set tracking and a topic on a journey email step

Set `tracking.opens` or `tracking.clicks` in a `send_email` step to override the organization's
tracking defaults. Set `topicName` to use a named topic in the run's namespace for subscription
checks and unsubscribe links.

### Return to your app after Domain Connect

Pass `returnUrl` when you build an apply URL for a sending domain or a custom tracking domain. After the registrar returns, Samva handles the result and sends the browser back to your app with the outcome and domain IDs.

## @samva/cli@0.47.0

### Run WhatsApp Flows in a namespace

Use a namespace-scoped API key to create a Flow in your namespace's template project and register
it on your WhatsApp business account. Pass `flowJson` when recording a version, or run
`samva whatsapp flows publish <flow-id> --file ./flow.json`.

Pass `flowActionData` when sending a template with a navigate Flow button to supply data for its
first screen. Set `submissionHandler: "app"` when creating the Flow to receive completions without
a hosted-agent reply. WhatsApp `message.received` webhooks include `conversationId` and provide
`replyToMetadata` when Samva can match the reply to the original send.

## @samva/cli@0.46.0

### List snoozed threads by wake time

Pass `snoozed: true` with `order: "wake"` to the thread list calls, for one mailbox or across
your mailboxes, to get the threads due to wake soonest first. Threads that wake at the same time
come back in thread ID order, and `nextCursor` continues in the same order. Search results
(`q`) keep relevance order.

In the CLI, pass `--snoozed --order wake` to `samva mailboxes threads` or
`samva mailboxes all-threads`.

### Continue WhatsApp account, integration search, and integration tool lists with a cursor

**Breaking:** Read `items` from each response and pass `nextCursor` as `cursor` on the next
request. Stop when `nextCursor` is `null`.

- WhatsApp account lists replace `page` and the `pagination` object with cursors.
- Integration search and tool lists replace `offset`, `nextOffset`, and `total`. To continue
  the tool list on an integration, pass `toolPage.nextCursor` to `integrations.listTools`.
  If the inventory changes and the request returns 409, restart the list without a cursor.
- In the CLI, pass the printed cursor to `samva whatsapp status --cursor <cursor>`. With
  `--json`, read `items` and `nextCursor` from the result.

To read one tool descriptor in chunks, keep passing `nextOffset` as `offset` with the same
`revision` to `integrations.readTool`.

### Retry a send that is still in progress

The SDK and CLI tell you how long to wait when a keyed send is still in progress. The Promise SDK
exposes the delay in the error response's `Retry-After` header. Use the original idempotency key
and request body to get the original message after the send succeeds.

### Inspect message events and rejected sends

Use `samva logs` or the SDK's `logs` operations to search message events by time, status, channel,
sender, and attribution. Use `samva logs show` to look up a message, rejection, or request ID.
API errors include the request ID when available.

### Email and WhatsApp operations no longer return `FlagDisabledError`

You can remove `FlagDisabledError` handling for email and WhatsApp messages sent directly, on a
schedule, in a campaign, or from a mailbox. The error also leaves email campaign previews and
test sends, newsletter issue sends and signup confirmations, and WhatsApp business account, setup
link, template registration, and flow operations. SMS requests that require access to the staged
channel can still return this error.

### Journeys, newsletters, agents and integrations no longer return `FlagDisabledError`

These operations no longer list `FlagDisabledError` among their errors, so you can remove any
handling you added for them.

### Read repeatable flags in CLI help

In `--help --json`, each flag's `repeatable` field says whether you can pass it more than once.
The `required` field says whether you need to pass it at least once.

### Follow message logs from the CLI

If a script parses plain `samva logs` output, switch it to tab-separated fields or use
`--jsonl`. Piped timestamps use ISO 8601 UTC. The terminal shows local time with its offset
and accepts `--utc`.

Run `samva logs -f status:failed --jsonl` to print recent failures and follow new ones.
Follow mode reconnects automatically and can replay the last 72 hours of stream events.
Use `--since` to read older entries within your plan's log window.

Effect SDK users can stream message log events with `events` from `samva/effect/logs`.

## @samva/cli@0.45.0

### Responses no longer carry member emails

**Breaking.** Scheduled messages, campaigns, and campaign runs no longer return `actorEmail` or
`memberRole`, and an API key's `owner` no longer returns `email`. Read `createdBy`, the creating
member's user id, for attribution; for a schedule or campaign created with an API key it is the
key owner's user id. An API key's `owner` keeps `id` and `name`.

`samva api-keys get` shows the owner's name without an email address.

### Enable receiving with the domain id alone

**Breaking.** `email.enableReceiving` no longer takes `domain`: the `id` names the domain. Remove
`domain` from the call, or the request is rejected as an unexpected field:

```ts
await samva.email.enableReceiving({ id: domain.id, catchAll: true });
```

`samva email receiving enable <domain-id>` no longer takes `--domain`.

### See a domain that is being removed

Domain reads (`email.listDomains`, `email.getDomainById`, and `email.addDomain`'s response) carry
`deleting`. It is `true` once `email.removeDomain` is accepted: removal finishes in the background,
the domain sends nothing meanwhile, and once teardown completes the domain reads as not found.

When Samva answers with a server error that carries no error details, such as a gateway `503`, the
CLI says the service is temporarily unavailable and that the request may already have been
applied, instead of printing a decode failure.

### Results on stdout, clearer help, safer Git push

`samva templates check`, `build`, `publish` and `render --out` print their result to stdout when
piped, where they printed nothing before. Text help marks required flags with `(required)` and every
`--yes` as required outside a terminal. `samva mailboxes --help` groups its commands, and derived
commands show one-line summaries. An argument that is not an id fails with the command that lists
the right ids. `samva scheduled-messages resume` takes `--dry-run`. A template project's Git
credential helper runs the CLI that configured it and names itself when it fails.

## @samva/cli@0.44.0

### Mail imports check plan storage before uploading

`mailboxes.createImportUpload` returns a `PaymentRequiredError` (402) when the import's archives
total more than about twice the organization's remaining mailbox storage. The error's message
names the storage the import needs and what is left.

`samva mailboxes import` registers every archive before uploading any bytes, so a storage refusal
appears before the upload starts. When a later archive in a tree is refused, the command discards
the import it started.

### Import mail archives over 5 GB

**Breaking for SDK callers.** Use the `archiveId` and `partSizeBytes` from `mailboxes.createImportUpload`
to request part URLs with `mailboxes.signImportUploadParts`. Upload each part and pass its ETag
to `mailboxes.completeImportUpload` before calling `mailboxes.startImport`.

`samva mailboxes import` uploads and retries parts automatically. Each archive can be up to
64 GiB, with a 256 GiB total per import.

### Run any public API operation from the CLI

Use `samva --help` to find dedicated commands for public API operations. Derived commands accept
typed flags or a full JSON payload through `--data`, support `--dry-run` for mutations, and stream
cursor pages with `--all --jsonl`. Existing command paths and flags continue to work.

## @samva/cli@0.43.0

### Prepare and test Shopify post-delivery check-ins

Read the recipe and its sample inputs, check connected resources, and save your setup to resume
later. Preview an exact publication, then run a test to the signed-in owner's verified email or
WhatsApp. Delivery details include skipped recipients and observed replies. WhatsApp template
submission also accepts an exact publication and business account for reviewed submissions.

### See what a check-in's message needs before you activate

Recipe readiness reports `publication.inputIssues` when a journey cannot supply an input the
selected email publication requires, and `samva journeys readiness` lists each issue with how to
fix it. Publishing a journey refuses that publication with the same issues.

Activate a reviewed check-in with `samva journeys recipe-setups activate` or the SDK's
`integrationCatalog.recipeSetupActivate` operation. Retrying with the same revision and selection
reuses the setup's published journey. Readiness returns the selected publication's input
parameters, including those of the pinned approved WhatsApp registration.

### Report empty template projects in the CLI

`samva templates clone` and `samva whatsapp flows publish` now report when a template project has
no templates.

### Permanently delete mail from Trash

Use the SDK's `mailboxes.deleteThread` or `samva mailboxes threads delete` to permanently delete a
thread in Trash. To delete every thread currently in a mailbox's Trash, use `mailboxes.emptyTrash`
or `samva mailboxes trash empty`. Empty Trash returns the number selected for deletion.

Subscribe to `mailbox.thread.deleted` to receive deletion events for individual deletes, Empty Trash,
and automatic expiry after 30 days in Trash.

### Read and organize Spam

**Breaking:** Use `mailboxes.listThreads({ id, folder: "spam" })` or
`samva mailboxes threads MAILBOX_ID --folder spam` to find screened email. To mark a thread
Not spam, set its folder to `inbox` with `mailboxes.updateThread` or
`samva mailboxes thread-update MAILBOX_ID THREAD_ID --data '{"folder":"inbox"}'`.
The quarantine release operation and command have been removed.

For held malware metadata, replace `mailboxes.listQuarantine` with `mailboxes.listSpamHeld`
and `samva mailboxes quarantine list` with `samva mailboxes spam list`. Use
`mailboxes.discardSpamHeld` or `samva mailboxes spam discard` to discard held malware.
The grants for these operations are `spam.read` and `spam.discard`.

Replace the `mailbox.message.quarantined` subscription with `mailbox.message.spam`
for screening metadata. Replace handlers for `mailbox.message.released` with
`mailbox.message.received` handlers. That event also covers ordinary inbox arrivals.

Use `mailboxes.emptySpam` or `samva mailboxes spam empty` to permanently delete the
threads currently in Spam. Individual Spam threads support Delete forever and expire
after 30 days in Spam.

## @samva/cli@0.42.0

### Keep agent state, start Workflows, and schedule runs

Agent modules can export `State` to keep data across calls and publishes. Use
`ctx.state.agent` for data shared across conversations and `ctx.state.conversation`
for data scoped to one conversation.

Register a named Workflow in `defineAgent` and start it with `ctx.workflows.start`.
Running Workflows keep the module version that started them. Add a handler to
`schedules` with a UTC cron expression to run it from the current published version
without a model turn.

Publish a module that uses state, Workflows or schedules with `samva agents publish`.

### Author email and WhatsApp templates from a brief

Pass `channel: "email"` or `channel: "whatsapp"` to template suggestions and creation from a
brief. Suggestions include `channel`; their `slug` can be null, so handle that before using it.

The CLI accepts `--channel email|whatsapp` on `templates suggest` and `templates from-brief`.
Create brands with `brands create <slug> --name <name>` and select the default with
`brands default <slug>`. Link independently published channel templates through
`templates families list`, `get`, `create`, `attach`, and `detach`. Detaching keeps the template.

Pass `variantOf` with an existing template's id to make its other-channel version in one call: the
new template is created in the source's namespace, mounts a snapshot of the source's current draft
for the template assistant (with a `variant-source.json` naming the source, its entry and revision),
and joins the source's family. Retrying with the same idempotency key finishes the same version; the
key refuses a different source.

Template families now carry `namespaceId`. `createFamily` accepts one, a family from a template
takes that template's, and a member must share its family's namespace. Namespace-scoped keys can
use every family endpoint within their own namespace.

Template registrations include `templateChannelVariantId`, the exact content a registration last
submitted. Pin a journey step or scheduled send with it and the registration `id`.

## @samva/cli@0.41.0

### Authoring 0.24.0

The CLI bundles authoring 0.24.0 for local template builds, checks and exports, and new projects
start from a starter on 0.24.0. That release's editor, which `samva templates dev` runs from the
project, shows Design with the theme's real colours and fonts and saves Design edits with Save
version instead of a separate Apply.

### Write agents as code and publish them as immutable versions

Define a hosted agent in TypeScript with `defineAgent` and `defineTool` from `samva/agent`. An
entry module registers its instructions, Markdown skills and tools by name. A tool declares an
Effect schema for its input, whether a repeated call is safe (`replay: "safe" | "unsafe"`), and an
optional `approval` floor that combines with your decision rules; the stricter requirement wins.
Each call receives its own `ctx` for mailbox reads and replies in the current conversation,
integration calls and memory. Test a project offline with `defineEval`, `runAgent` and `runEval` from `samva/agent/test`, which run a tool
against a fake `ctx` and keep input validation. In a fake conversation context, set
`ctx.capability.trigger.target` to `{ mailboxId, threadId, messageId }`, or `null` when there is no
mailbox target.

Publish a module with `client.agents.publishVersion` or `POST /v1/agents/{id}/versions`, passing the
draft `revision` and a bundle of one ES module plus its manifest. Samva stores the source by its
SHA-256 digest without running it, and each publish creates the next immutable version. Publishing
identical code returns `published: false`, and a stale `revision` returns 409. Reading a version now
returns its `bundle` (digest, size, manifest) and `authoring` (`builder` or `code`). The existing
`publish` endpoint remains available for dashboard-generated modules.

The CLI adds project commands and extends publication:

- `samva agents init <dir> --name "<name>"` scaffolds a project with an entry file.
- `samva agents build <dir>` bundles it into one module.
- `samva agents info <dir>` lists what the entry registers and reports problems with coded
  diagnostics, without writing a bundle.
- `samva agents publish <agentId> --dir <dir>` publishes the project as the next version.

Saving a change to an agent's settings in the dashboard rebuilds the draft's module from those
settings, so a dashboard publish replaces code in the draft. Versions you already published keep
their code.

### Merge duplicate contacts

Merge two contacts with `client.contacts.merge({ id, from })` or
`samva contacts merge <id> --from <contact-id>`. The kept contact receives their identities,
subscriptions, and activity. Absorbed IDs continue to resolve to the kept contact, and responses
include `mergedInto` when an absorbed ID was requested.

Hosted agents merge through a verified connection with
`client.contacts.mergeByConnection({ id, connection })` and their current signed admission.
The separate operation derives the other contact from the connection's verified email.

### Run Shopify journeys independently for each order

Use `enrollment: { type: "shopify_order", shop: "your-store.myshopify.com" }` in a journey
definition to give each order its own run and saved event inputs. Waits, goals and event branches
match that order. A `shopify.refund_created` goal stops the same order's check-in, including when
the refund precedes enrollment. Journeys without `enrollment` retain contact-scoped behavior.

WhatsApp steps can fill template parameters from the saved trigger event:

```json
{
  "template": "order-check-in",
  "eventBindings": { "order_number": "order.name" }
}
```

Email steps can pin a `publicationId`. WhatsApp steps can pin
`pinnedRegistration: { registrationId, templateChannelVariantId }` with an explicit
`businessAccountId`. Republishing does not replace pinned content; approval, consent and suppression
still apply when sending.

Shopify customers with only a customer phone can receive eligible WhatsApp sends. Shared-phone
conflicts do not merge contacts, and email subscription does not grant WhatsApp marketing consent.
The CLI accepts these fields in `samva journeys create` and `samva journeys draft` definitions, including
offline `--dry-run` validation.

### Handle mailbox and contact events in agent modules

**Breaking:** Replace `defineExtension` and the `samva/mailbox`, `samva/mailbox/test`, and
`samva/mailbox/webhook` authoring exports with `defineAgent` from `samva/agent` and its `events`
handlers. The `extensions` and `extensionInstallations` SDK services and their REST endpoints are
removed. Use ordinary webhooks for code you run on your own server.

Replace `samva extensions` commands with the agent project commands: scaffold with
`samva agents init`, inspect with `samva agents info`, build with `samva agents build`, and publish
with `samva agents publish <agentId> --dir <project>`. Select the mailbox endpoints the agent
should handle. Previously published extensions are retained without running and are not converted
automatically; publish their handlers as agent modules.

Register mailbox event names or custom contact event names under `events`. Each handler receives
`{ id, type, timestamp, data }` and a fresh `ctx` with its event id and attempt. Failed handlers
retry with the same event id; make external effects safe to repeat. Mailbox reads and replies stay
scoped to the event and follow your decision rules. An explicit `mailbox.message.received` handler
handles that message without also starting an automatic model reply; conversation history remains.

For offline tests, use `runAgent` and `createTestClient` from `samva/agent/test` with a supplied
fake context instead of `runExtension` and `mailboxEvent`.

## @samva/cli@0.40.1

### Refresh the bundled runtime

The CLI includes Effect 4.1.4, including its command wizard parsing fix and restored MCP skill discovery on earlier protocol revisions.

### Validate tracking recipients before making requests

`samva email tracking recipient get` and `set` reject invalid email addresses before
authentication or API requests. Preview and apply use the same validation and domain
normalization as the API.

### Identify template share-link and mailbox import commands in JSON output

Results and errors from `samva templates share-link`, `samva mailboxes import`, and
`samva mailboxes import-status` identify the full command, such as `templates.share-link.create`,
in the JSON envelope's `command` field.

## @samva/cli@0.40.0

### Create and manage template share links

Use `samva templates share-link create|update|get|rename|delete <project-id>` to share a saved
template project and manage its link. Create accepts `--slug`; rename requires it. Get reports
views and opens. Delete requires `--yes` and keeps copies people already opened. Every mutation
supports `--dry-run` without contacting the API.

Copy every email from a share link into the current organization with
`samva templates create --data '{"shareLinkSlug":"context-dev"}' --json`.
The result includes the project ID, and repeated opens reuse the existing copy. Local template
builds resolve the exported bundle's embedded brand without fetching its original organization's
brand.

### Agents follow up on contact events

Agent definitions accept `eventTriggers` for contact events that start a turn on an existing
conversation, and `followUpTemplate` for an approved WhatsApp template to send outside the service
window. Configure both through the SDK or the CLI's `agents draft` JSON definition, then publish
the agent. Inside the window, the agent replies in its own words.

## @samva/cli@0.39.0

### Stay signed in while you use the CLI

`samva login` no longer expires on a fixed date a week after you sign in. Samva extends the session
each day you use the CLI, and the CLI now asks for a new login only when Samva reports the session
has ended. Credentials saved by earlier releases keep working without a new login.

### Inspect, edit, and publish hosted agents

Use `samva agents get` to inspect a hosted agent, `update` to rename it or change its monthly spend
cap, `draft replace` to load a whole draft definition from a file or stdin, and `publish` to publish
it. Mutations support `--dry-run`, draft replacement requires the revision you read, and publishing
can read the current revision for you.

### `samva api` sends `{}` for a write with no fields

A `POST`, `PUT`, or `PATCH` through `samva api` with no fields and no `--input` now sends `{}` as a
JSON body. Endpoints whose fields are all optional, such as setting the default sender, accept it;
before, they refused the request with a validation error.

### Check templates whose CSS uses a property with no client data

Authoring 0.23.1 stops `samva templates check` from failing when a template's CSS uses a property the
email client data has no entry for on some client, such as `word-wrap` on Gmail for iOS. The check
runs the project's own `@samva/vite`, so update the project's `@samva/markup` and `@samva/vite` to
0.23.1 to get it. The property is then reported as unknown support for that client, an info finding
that appears in `--json` output.

### Start a template from a brief

`samva templates suggest <brief>` lists the three gallery designs a new email for that brief starts
from. `samva templates from-brief <brief>` creates the template project from the first of them (or
`--gallery-template <id>`) and prints the editor link, which opens the template assistant with the
brief ready to send. `samva templates init` names its gallery design with `--gallery-template`
in place of `--starter`, the same `galleryTemplateId` the API, SDK, and MCP use.

### `samva email senders list` shows whether each sender can send

Each sender prints a `Sendable` line: `no` means sends from the address are refused because your
organization does not own a verified sending identity for it or its domain.

## @samva/cli@0.38.0

### Find your hosted mailbox domain

`samva org current` human output changes from a bare slug to labelled slug and hosted-mail-domain
fields. Scripts must read `samva org current --json` and select `data.activeOrgSlug` instead of
capturing the human output, for example:

```sh
org_slug=$(samva org current --json | jq -r .data.activeOrgSlug)
```

Both API keys and signed-in sessions receive `organization.hostedMailDomain` in JSON. Use that
domain in `samva mailboxes create --address hello@<hostedMailDomain>` instead of guessing it from
the slug.

### Portal link commands name themselves in JSON output

`samva namespaces portal-links create`, `list`, and `revoke` reported their `command` as
`namespaces` in the `--json` and `--jsonl` envelope. They now report `namespaces.portal-links.create`,
`namespaces.portal-links.list`, and `namespaces.portal-links.revoke`.

## @samva/cli@0.37.1

### Always allow names the owner-only case

`samva mailboxes actions approve --always` now says that for a hosted agent's integration tool call
it lets the tool run without approval for every agent, which only the organization owner may do.
`mailboxes actions get` and `mailboxes needs-you --json` carry each held action's `alwaysAllow`:
who may approve with Always allow and whether you may.

## @samva/cli@0.37.0

### Give Customers a Hosted Namespace Portal

Create, list, and revoke customer portal links with `namespaces.createPortalLink`,
`namespaces.listPortalLinks`, and `namespaces.revokePortalLink`, or
`samva namespaces portal-links create|list|revoke`. Organization-wide callers can give a customer
access to domain setup, senders, activity, suppressions, usage, and mailbox names and addresses
without creating a Samva account. Links expire and can be revoked; access remains bounded by the
creator's current grants. The returned URL contains a credential and is shown only when created.

### Restrict Teammates to One Namespace

Invite a teammate with `organizations.inviteMember` or `samva org invite --namespace` to confine
their dashboard, Mail, API keys, and OAuth connections to one namespace. Provide their personal
mailbox address with `mailboxAddress` or `--mailbox-address`; add a usable domain to the namespace
or share an organization domain before inviting its staff.

Restricted members cannot access organization-wide administration. Their role and mailbox grants
continue to control the operations they can perform within the namespace.

## @samva/cli@0.36.0

### Share a sending domain across namespaces

Organization-level email domains accept `shared` on create, update, and list requests. Senders
inherit domain sharing. Namespace credentials can read and send from shared domains while using
their own sending health and suppressions; changes require organization authority.

**Breaking:** `email.setDefaultSender` takes a request body; raw HTTP callers send `{}` for the sender's own
scope or `{ "namespaceId": "ns_..." }` for a namespace override.

Choose a shared sender as a namespace default with `email.setDefaultSender`. Replace namespace
defaults before unsharing a domain. The CLI domain commands accept `--shared`, and MCP domain
tools accept `shared`.

## @samva/cli@0.35.0

### Manage suppressions within a namespace

Email suppression entries include `namespaceId`. Namespace suppressions apply only within that
namespace; organization-level suppressions (`namespaceId: null`) protect every namespace.
`email.listSuppressions` and `email.countSuppressions` accept `namespaceId` to select exactly one
namespace. Organization credentials read all scopes without a filter; namespace credentials list,
count, and remove only their own entries. Imported restrictions follow the contact's namespace.

Use `samva suppressions list` with optional `--namespace`, `--type`, `--status`, and `--search`
filters. Review an entry before removing it with `samva suppressions remove <id> --yes`; use
`--dry-run` to preview removal. Removing one entry leaves other applicable suppressions intact.

### Namespace-scoped OAuth connections

**Breaking:** upload staged attachments again with the namespace credential before completing or
sending them. Namespace credentials no longer reach uploads without recorded namespace ownership.

Choose an optional namespace after the organization when connecting an OAuth or MCP client. The
connection and its refreshed tokens remain confined to that namespace. Existing organization-wide
connections keep their scope.

## @samva/cli@0.34.0

### Topic IDs start with `tpc_`

**Breaking:** topic IDs now start with `tpc_` instead of `unsub_`. Every existing topic keeps its
suffix, so `unsub_7q2xk9mvt4znw8rh` is now `tpc_7q2xk9mvt4znw8rh`. Requests that pass an `unsub_`
ID are rejected.

Replace the prefix wherever you store a topic ID (configuration, environment variables, your own
database) and upgrade the SDK and CLI together. Validation in the SDK, the CLI, and
`@samva/webhooks` accepts only `tpc_`. Unsubscribe links in mail you already sent keep working.

Topic IDs held outside the API do not carry over. Change these by hand:

- **Newsletter issue files:** change `topic: unsub_…` in each issue's front matter to the `tpc_` ID
  before the next build or send.
- **Signup form embeds:** change `/v1/public/topics/unsub_…/subscribe` to the `tpc_` ID.

Hosted newsletter archives and their custom domains published before this release stop serving, and
issues sent before it do not return to a rebuilt archive.

## @samva/cli@0.33.0

### Subscribing a contact never overrides their unsubscribe

**Breaking:** `topics.setSubscriptions` with `channel: "email"` and `status: "subscribed"` leaves
contacts who explicitly unsubscribed from the topic unsubscribed. The response adds `kept`, the number of
contacts left that way, and the CLI prints it. Only the recipient can resubscribe, from the
preference page or by confirming a double opt-in email. The check runs in the same transaction as
the write, so a signup form or sync can subscribe readers without reading their status first.

## @samva/cli@0.32.0

### Describe Samva as email and WhatsApp for AI agents

The package READMEs now say that AI agents get their own addresses and WhatsApp numbers on the same
platform. No code changes.

### Opt-Out Campaign Audiences

**Breaking:** Opt-out campaigns and newsletter issues require an added contact, a subscription to
any topic, or explicit opt-in on the campaign's channel. For a contact that lacks that evidence,
import it, confirm its signup, subscribe it, or manually add it to a static contact group.

The SDK exposes the nullable, read-only `Contact.addedAt` field and the `not_added` campaign skip
reason. CLI campaign reports include `not_added` in skipped-recipient counts. Named sends and
journey emails keep their existing recipient rules.

### Email addresses and sender names

**Breaking:** send bare email addresses with ASCII dot-atom local parts. Quoted local parts and
non-ASCII local parts are refused with field guidance. Unicode domains such as `bücher.de` are
converted to punycode automatically.

Sender display names containing quotes, backslashes, or Unicode are encoded for delivery.
Attachment download filenames preserve Unicode and punctuation. Email subjects, sender names,
and attachment filenames must not contain control characters.

### Assume opt-in when importing platform lists

**Breaking:** remove `suppressionFree` from import requests and omit the CLI's `--suppression-free`
flag. File evidence is optional: use `--file readers.csv`, or keep `EVIDENCE=PATH` to declare an
export's scope, such as `--file unsubscribed=left.csv`.

Imports from beehiiv, Mailchimp, Substack, and Kit assume readers opted in to the destination topic
when permission evidence is missing or blank. Include any unsubscribe, suppression, or bounce
exports to preserve their restrictions. Unrecognized nonblank statuses remain conflicts, and an
import never restores an existing Samva unsubscribe, suppression, or bounce. Contact import
provenance records when permission was assumed.

### Treat empty environment overrides as unset

An empty `SAMVA_API_URL`, `SAMVA_PROFILE`, `SAMVA_ORG`, `SAMVA_API_KEY`, or `XDG_CONFIG_HOME` now behaves as if the variable were not set. A CI variable that expands to nothing no longer produces an empty API URL, a "Profile does not exist" error, or a spurious `--org` conflict with an API key.

### Agent setup jobs

**Breaking:** rename `preset` to `setupJob` in agent draft requests and replace `blank` with
`support`. The job values are `support`, `store`, and `booking`.

Create requests also accept `setupJob`, and agent records return the stored value or `null` when
no job was provided.

Use `samva agents create "Shop assistant" --setup-job store` to create an agent from the CLI.

### `samva whatsapp` commands

WhatsApp is available to every organization, and the CLI now registers the `samva whatsapp` command
family: `status`, `send` (text, media, interactive, reactions, templates and flow tokens),
`setup-links`, `flows`, `broadcasts`, registrations and `message status`. Run
`samva whatsapp --help` for the full list. `samva whatsapp broadcasts create` takes a required
`--topic-id`, like `samva campaigns create`.

## @samva/cli@0.31.0

### Template Editor Shortcuts

The CLI bundles authoring 0.23.0. In the template editor, ⌘S / Ctrl+S saves a version, ⌘ / Ctrl
with +, − or 0 zooms the canvas (including while focus is inside the email), and Escape closes an
open panel. Keys match the physical key, and on macOS only ⌘ triggers save and zoom.

### Permanently delete templates and projects

**Breaking:** Replace `templates remove` with `templates delete <id>`. Use `templates projects delete <id>` to delete a project and every template in it. Preview either command with `--dry-run`, then pass `--yes` to confirm permanent deletion. Sent-message history keeps its snapshots. Template publication and type generation include every registered entry.

### Decision rules for mailbox actions and agents

#### Decision rules and held actions

Mailbox actions carry a decision with `allow`, `hold`, or `refuse`, its decider, reason, and scopes.
Configure organization, mailbox, and API key rules with the policies API, or use an agent's
`definition.policy`. Each rule supplies either a `decide` default or an `atLeast` floor.
Policy reads return `version`; replacement and clear requests require the observed `ifVersion`.
Stale writes return `409`. Clearing rules advances the version, so an earlier write cannot restore
removed permissions.

This is a breaking change: agent `mode`, integration grant `requireApproval`, mailbox grant and API
key `sendMode`, and mailbox policy CRUD are removed. Extension installations use `policy` instead
of `sendMode`. Model decisions hold with `judgeUnavailable` when judging is unavailable.

Needs you returns `heldAction` items, including tool calls, and counts them as `heldActions`.
Pending-approval webhook events carry the same decision as the action. Approval and denial requests
require the observed `decision.reviewRound`; a stale round returns `409`. Approve with `edits.text`
or `edits.html` to review changed message content before sending. Supplying only one email body
clears the other body.

The CLI adds `policies get`, `policies set`, and `policies clear`, with `--if-version` for explicit
version checks. Extension installation accepts `--policy`, and mailbox approval supports
`mailboxes actions approve --edit-text`. Approve and deny require `--review-round` from
the held action. The `--send-mode` flag is removed.

### Device Sign-In Link

`samva login` leads with the complete sign-in link, which carries the code, and asks you to confirm
the page shows the same code. From another device, open the verification page and type the code;
the page now accepts it. A dropped connection or a temporary server error while waiting for
approval no longer ends the login; it keeps waiting until the code expires.

### Use one namespace flag across CLI commands

**Breaking:** Replace `--namespace-id` with `--namespace` on topics and newsletters commands. List mailboxes, webhooks, hosted agents, and API keys with `--namespace`. Move WhatsApp and SMS numbers with `namespaces assign` and `unassign` using `--whatsapp-number` or `--sms-number`; each requires its channel to be enabled.

### Judge agent actions and test their decisions

#### Judge actions and hand conversations to staff

Model decision rules use a cautious judge, charged to the organization's AI usage. It allows or
holds an action; failures hold for a person. Decisions include judge latency and instruction version.
New agents use Auto, and presets copy rules and guidance into their policy.

Agents can call `hand_to_team` with a reason and optional draft. The conversation moves to staff
and records a held `handoff` decision with the agent as its decider.

Approve with `always: true` (CLI `--always`) to add an actor rule while preserving safety floors.
Saved tests use expected decisions per action in place of `approvedReply`; simulations identify
wrongly allowed and wrongly held actions.

### Mailbox Relevance Search

Mailbox thread queries search by meaning and keywords, ranked across the best 100
threads. Filters narrow that result set, and pagination retains its original
order. The SDK descriptions and CLI help explain this behavior and the short
indexing delay for new messages. Filter-only lists keep their recent-activity order.

### Read and clear an agent's always-allowed rules

#### Agent policy scope

`policies.getPolicy`, `setPolicy` and `deletePolicy` accept the `agent` scope kind
(`samva policies get agent <agent-id>`). An agent scope holds the rules added by approving its
actions with `always: true`; they apply on top of the agent's published rules. Clear the scope to
make those actions wait again.

### Mailbox sending readiness

Mailbox email endpoints expose pending, ready, or failed sending readiness. Mailbox creation returns
while hosted sending setup runs in the background. Pass an idempotency key when creating a mailbox
to retry safely, including with `samva mailboxes create --idempotency-key`. If sending setup fails,
contact support to recover the address.

### Use namespace scope across scheduled sends and reports

**Breaking:** An agent's knowledge sources must belong to its namespace. Attach organization-level sources only to organization-level agents.

Use `--namespace` with scheduled messages, analytics, conversations and knowledge sources. Namespace keys keep every operation in their own namespace, including a scheduled send when it fires.

## @samva/cli@0.30.0

### Clear a catch-all webhook without interrupting receiving

Pass `endpointId: null` to `email.updateCatchAllConfig` to remove a catch-all's webhook endpoint
while keeping catch-all enabled. Set `unknownRecipientMailboxId` in the same update to send
unknown-address mail to that mailbox; without a mailbox, unknown addresses are dropped without a
bounce. Omitted settings stay unchanged.

`samva email receiving update <domainId>` sets or clears the webhook endpoint and unknown-recipient
mailbox in one request.

### List and read templates on every channel

`samva templates list` and `samva templates get` read email, WhatsApp, and SMS templates through
the SDK, including its automatic read retries. An organization holding templates on more than one
channel no longer fails while decoding the response.

### Reject undeclared JSON input fields

**Breaking:** remove undeclared fields from JSON command input, including nested objects. For
`samva webhooks update <id> --data`, replace `events` with `eventTypes`. Template and journey JSON
must also match the fields their operations declare. Arbitrary template data, metadata, and webhook
test data remain supported.

Invalid input fails before sending a request and names each rejected field. API errors preserve
`MalformedRequestError` and its field guidance so scripts can correct the request before retrying.

### Describe Samva as the email and WhatsApp API

The package README and npm description now call Samva the email and WhatsApp API.

## @samva/cli@0.29.2

### Read mailbox messages with empty optional fields

`samva mailboxes read` accepts messages with null campaign and sender fields, including with
`--json`. Mailbox responses keep dates as strings and preserve null fields in JSON output.

### Update template authoring dependencies

The CLI bundles SML 0.22.1 and Effect 4.1.2 for local template authoring and rendering.

## @samva/cli@0.29.1

### Receive mail on your own domain

Enable catch-all receiving before creating a mailbox, webhook endpoint, or forwarding rule.
Domain reads include `unknownRecipientMailboxId`. Set it through `email.updateCatchAllConfig`
to deliver unknown addresses to an active mailbox on the same domain, or pass `null` to drop
them without a bounce. Matching forwarding rules, mailbox addresses, and catch-all webhooks
keep their routing.

### Clarify mailbox Retry availability

SDK documentation and CLI help explain that an eligible queued mailbox action can be retried while
cleanup from an ended send attempt waits. Retry preserves existing delays and the original deadline;
running send attempts and attempts with unknown status remain protected.

## @samva/cli@0.29.0

### Validate resource names

Create and update requests through the SDK and CLI reject organization, mailbox, mailbox endpoint display, sender, contact, contact group, campaign, newsletter, topic, and OAuth client names longer than 120 characters. Mailbox label display names are limited to 40 characters. Existing longer names remain readable; shorten a name when changing it.

### Find a conversation's threads across mailboxes

`mailboxes.listOrganizationThreads` accepts `conversation`, a conversation ID, and lists the threads that conversation has in the mailboxes you can read, newest activity first. A conversation holds at most one thread per mailbox, and mailboxes you cannot read never appear. The `mailboxes_threads_list` MCP tool takes the same filter.

```ts
const page = await samva.mailboxes.listOrganizationThreads({ conversation: "conv_...", limit: 1 });
```

### List your drafts across mailboxes

Use `mailboxes.listOrganizationDrafts` in the Promise or Effect SDK to list your own drafts across the mailboxes you can write to. Each summary carries its mailbox's `id`, `address`, and `kind`. Repeat `mailboxId`, or filter by `kind` and `threadId`, and page with `nextCursor`. Only the author sees a draft, and a personal mailbox's drafts stay with its owner.

```ts
const page = await samva.mailboxes.listOrganizationDrafts({ kind: "shared", limit: 20 });
```

The `mailboxes_drafts_list` MCP tool returns the same bounded page.

### Organize threads and decisions across mailboxes

Use `mailboxes.listOrganizationThreads` in the Promise or Effect SDK to read threads across the mailboxes you can access. Filter by mailbox, personal or shared kind, and active or Done state. Done includes your own Done threads and closed shared conversations, each once. `mailboxes.getNeedsYou` lists held sends you can approve and quarantined messages you can release, with counts across mailboxes.

Thread updates accept `done` for the current reader and `closed` for everyone in a shared mailbox. A new live message clears every reader's Done and reopens Close. Personal mailboxes refuse Close; archive their threads instead. Read the resulting state from the thread; Done and Close emit no webhook or event-stream event.

The CLI adds `samva mailboxes all-threads` and `samva mailboxes needs-you`. Use `samva mailboxes thread-update --data` to update Done or Close.

## @samva/cli@0.28.0

### One Idempotency Option Across the SDK

**Breaking:** Pass idempotency keys in the second options argument as `{ idempotencyKey }`.
Raw HTTP callers send `Idempotency-Key`; body and query spellings are removed. Both clients
supply a fresh key for every idempotent operation and reuse it across automatic retries.

The Promise client retries reads and idempotent mutations, accepts client-level and per-call
`maxRetries`, and adds lazy `.pages()` and `.items()` async iterators to cursor lists.
OAuth clients can select an organization with `orgSlug`.

**Breaking:** Import mailbox extension helpers from `samva/mailbox`, `samva/mailbox/test`, and
`samva/mailbox/webhook`. Handlers receive the normal client and call
`ctx.samva.mailboxes.reply({ id, messageId, text })`. Event dispatch preserves deterministic
send keys. The CLI extension scaffold uses these imports and flat calls.

For `samva events send`, pass `--idempotency-key` instead of embedding a key in `--data`.

### Templates build with authoring 0.22.0

`samva templates` commands bundle `@samva/markup` and `@samva/vite` 0.22.0. Issue layouts can place the issue's title and date with `<IssueTitle />` and `<IssueDate />`; `IssueDate` reads an optional `date: YYYY-MM-DD` frontmatter field. Output for existing templates is unchanged.

### Newsletters own issue publishing

Use `newsletters` for newsletter management, `newsletters.issues` for issue authoring, and
`newsletters.domains` for custom domains on the Promise client. Effect callers import
`samva/effect/newsletters`, `samva/effect/newsletter-issues`, and `samva/effect/newsletter-domains`.

The API uses `/v1/newsletters/:id/issues/*` and `/v1/newsletters/:id/domains/*`; CLI commands use
`samva newsletters`. Topic issue routes, SDK namespaces, MCP `issues_*` tools, and topic archive
fields are removed. Newsletter mutations accept one optional `Idempotency-Key` header. Consent,
subscriptions, sending defaults, and campaign audiences continue to use `topicId`.

Discover archive domains with `newsletters.domains.list` or `samva newsletters domains list`.
The hostname-ordered response includes verification snapshots and an opaque `nextCursor`.

## @samva/cli@0.27.0

### Author newsletter issues and pin saved content to campaigns

The SDK adds `topicIssues` on the Promise client and `TopicIssues` at
`samva/effect/topic-issues`. The CLI adds `samva topics issues` for creating and editing Markdown
issues, checking and previewing email or web output, and saving commits. Listing issues returns
each draft's title and its latest campaign send, and needs messages read access beside contacts
read access. Issue authoring is Preview and requires access for your organization.

Campaigns accept `content.issue: { path, commit }` with `audience.topicId` to select a saved issue.
The saved title and preheader supply the email content, and each run keeps its selected path and
commit. Use the CLI's `--issue-path` and `--issue-commit` options to select that content.

### Use SML 0.21 for template projects

Update your project's `@samva/markup` and `@samva/vite` packages to 0.21.0. Compiled templates use
`sml: 2`; direct renderer calls select output with `{ target: "email" }` instead of
`{ channel: "email" }`.

### Publish sent newsletter issues on the web

Publication sites are Preview and available to selected organizations. Enable an opt-in topic's
archive with `archiveEnabled` and choose its `<publicationSlug>.samva.app` hostname. Sent issues
appear in the archive, RSS feed and sitemap; saving a draft does not publish it.

The SDK adds `topicPublicationDomains` on the Promise client and `TopicPublicationDomains` at
`samva/effect/publication-domains` to add, inspect and remove custom publication domains. The CLI
adds `--archive enabled|disabled` and `--publication-slug <label|none>` to topic settings.

Email sent with publication Preview access includes a private view-in-browser link to that
delivery's frozen content. Compiled templates must support SML's web renderer; raw API HTML and
text are also supported.

## @samva/cli@0.26.1

### Open every package README by saying what Samva is

The `samva`, `@samva/webhooks`, `@samva/cli`, native CLI, and `@samva/mailbox` READMEs now open
with a one-line description of Samva. `@samva/cli` describes itself as an email tool and drops the
`cpaas` and `messaging` keywords.

## @samva/cli@0.26.0

### Subscribe contacts to topics

**Breaking:** Topics replace unsubscribe groups. Use `client.topics` (Effect: `samva/effect/topics`),
`audience.topicId` on campaigns, and `topicId` when requesting a confirmation email. Set each
contact's `subscribed` or `unsubscribed` status per topic and channel with `topics.setSubscriptions`.
Existing opt-outs carry over, and `opt_in` topics reach only subscribed contacts.

- Webhooks: subscription events carry `topicId`, `topicName`, and `channel` instead of group fields.
  Skipped-recipient receipts report `topic-unsubscribe` with a `topicId`, in the SDKs and in mailbox
  extensions.
- CLI: manage topics with `samva topics`. `samva subscriptions subscribe` requires `--topic-id`; the
  contact-group and unsubscribe-group flags are removed.
- Confirmation: a confirmation request creates the contact only once the recipient confirms.
  Outstanding confirmation links that named no unsubscribe group no longer work.

### Handle template build failures as `TemplateSourceError`

**Breaking:** When a template's source fails to build, saving, opening, publishing, or restoring a
workspace fails with `TemplateSourceError` (HTTP `422`) instead of `ConflictError` (`409`). Catch
`TemplateSourceError` wherever you caught `ConflictError` to read build findings. It is a
validation error and not retryable; the Effect client exports it from `samva/effect/errors`.

Its `diagnostics` hold the compiler's findings, each with a code, severity, and `origins` locations;
a failure with no location is a single `sml/build-failed` finding. If a save pulled in an outside
commit before the build failed, the error includes `revision`: reload the workspace, fix the
source, and retry. `ConflictError` now means only a real conflict, such as a moved branch head, a
save already in progress, or a reused idempotency key.

The CLI prints each finding's location and how to fix it. `--json` and `--jsonl` include every
finding in `details.diagnostics` and the next step in `next`.

### Pass query values as numbers and booleans

**Breaking:** Query parameters take numbers and booleans instead of strings, in both SDKs and
`@samva/mailbox`: for example `limit: 20`, `urlExpiresIn: 60`, `isActive: false`, `sendable: true`,
`shared: true`, and the mailbox `unread`, `starred`, and `snoozed` filters. Replace values such as
`limit: "20"`.

A call whose body has only optional fields no longer needs one. `campaigns.scheduleRun({ id })`
schedules a run with its defaults, and the Effect `Organizations.update()` and
`Email.updateTrackingDefaults()` send `{}`. CLI flags are unchanged.

### Import subscriber lists as a background job

**Breaking:** `contacts.bulkImport` is removed. Plan an import with `contacts.planImport`, start it
with `contacts.startImport` using the plan's preview hash and an idempotency key, and follow it with
`contacts.getImportJob`. Imports run as a background job instead of returning per-contact results.
List import is in Preview and must be enabled for your organization.

Import related beehiiv, Substack, Kit, or Mailchimp exports together. When files disagree about a
contact, the most restrictive status wins, and reimports keep existing unsubscribes, suppressions,
and bounces. Contact detail shows which import a contact came from.

In the CLI, preview with `samva contacts import --preset --topic --file EVIDENCE=PATH --dry-run`,
start with an idempotency key, follow progress with `samva contacts import-status`, and resume an
eligible failed job with `samva contacts import-resume`.

### Read a campaign run's results

`campaigns.getRunReport` and `samva campaigns report <campaignId> <runId>` return a run's delivery
outcomes, replies, topic unsubscribes, and skipped recipients, counted once per recipient. Opens and
clicks are marked directional and leave out those classified as automated.

### Download the CLI from GitHub

Each release on [SamvaHQ/samva-cli](https://github.com/SamvaHQ/samva-cli) attaches the native
`samva` executable for macOS and Linux on arm64 and x64, with a `SHA256SUMS` file, so you can
install without npm. The repository is a read-only mirror of the CLI's source, updated with each
release. The npm `repository` and `bugs` links point there; report problems as issues on it.

### Every agent draws AI credits

**Breaking:** Organization usage no longer has a Standard allowance: `standardGranted`,
`standardRemaining`, and `standardResetsAt` are removed, and `samva org usage` no longer prints
them. Every agent draws the plan's monthly AI credits instead. Show the balance from
`includedAiCredits`, `usedAiCredits`, `aiPackCredits`, and `aiResetsAt`.

## @samva/cli@0.25.0

### Set custom headers with `samva email send --header`

`samva email send --header 'Name: Value'` (repeatable) sets `email.headers`. The name is the text
before the first colon and the value is the rest. A pair with no colon, no name, or no value is
rejected before the request. The API rejects reserved names and headers past its limits.

## @samva/cli@0.24.0

### Rename a brand while pushing its CSS

`samva brands push <file> --name <name>` sets the brand's display name in the same update that
replaces its CSS.

### Read AI packs and the Standard allowance in usage

`billing` on organization usage now reports `aiPackCredits` (AI credits left from packs, `0` with
none), `standardGranted` and `standardRemaining` (the Standard allowance, in units of $0.001 of
model cost, so show it as a share), and the reset times `creditsResetsAt`, `aiResetsAt` and
`standardResetsAt`. Each is `null` when the billing provider cannot answer. `samva org usage` labels
the figures Sending credits, Extra sending credits, AI credits, AI credits from packs, Extra AI
credits, and Standard allowance, and prints the reset times.

### Update the CLI's embedded Bun runtime

Build native CLI releases with Bun 1.4.4, which rejects certificate chains containing the compromised eMudhra public keys.

## @samva/cli@0.23.0

### Choose the sender with `--from`

`samva email send` and `samva scheduled-messages create` take `--from <address>` and an optional
`--from-name`. The address can be a verified sender or any address on a verified domain. Without
`--from`, the send uses your default sender, else your only verified sender.

### A send with no default sender says which addresses you can use

When a send omits `from` and no default sender applies, the API now answers `FromAddressRequiredError`
(`422`) with the verified domains you can send from. The CLI prints them and suggests passing `--from`
with an address on one of them, or adding a sender there and running
`samva email senders set-default`. Before, an organization that already had a verified domain was
told to add one.

## @samva/cli@0.22.2

### Clear errors when a template project is on another authoring release

`samva templates check` and `samva templates dev` now check your project's `@samva/markup` and
`@samva/vite` before running anything. A project on another release line than your CLI stops with
the version it found, the line the CLI drives, and the `npm install` command that updates it.
Before, `check` could report only TypeScript errors and `dev` could fail inside the compiler.

### Register a template without building the project

`samva templates add templates/reset.tsx` reads the `defineTemplate` id from the file, so it no
longer builds the whole project first. It still builds when the id is not written as a string
literal in the one `defineTemplate` call.

### More helpful template findings

A `missing-asset-base` finding names the origin Samva serves a published template's assets from,
so `--asset-base https://cdn.samva.dev` checks a Samva project as it publishes. A `no-template`
finding on a partial, such as a file under `templates/blocks/`, says to render a template that
imports it.

## @samva/cli@0.22.1

### `--help --json` describes the command instead of crashing

`samva <command> --help --json` and `--jsonl` print one result envelope on stdout and exit `0`.
Its `data` holds the command's `description`, `usage`, `flags`, `globalFlags`, positional `args`,
`subcommands`, and `examples`, so an agent can discover the CLI one command at a time. Before, any
command below the root exited `1` with "Samva CLI failed unexpectedly." The root `samva --help
--json` uses the same shape, with the commands listed under `subcommands`.

## @samva/cli@0.22.0

### Fix template commands on a project with a brand, assets, or an older toolchain

`samva templates check`, `render`, `build`, `export`, and `snapshot` now pass `--org`, `--profile`,
and `--api-url` to the `samva:brand` lookup, which looked the brand up in the signed-in profile's
organization whatever you passed.

`samva templates snapshot` shows a template's imported images from the project's own files, so it no
longer needs `--asset-base`. A project whose `@samva/markup` or `@samva/vite` is on another release
line than the CLI's is refused with the `npm install` command that updates it, in place of a crash
inside the compiler. `check` names the `tsconfig.json` entry that declares the `samva:brand` and
image modules when `tsc` cannot find them.

`samva templates workspace diff`, `check`, and `fixture` read the workspace's current revision when
`--revision` is omitted.

### Type a send that names its template by slug

`samva templates types --by slug` generates types for code that sends `{ templateSlug,
templateData }`. `templateContent("welcome", data)` returns that pair, checked against the
template's input, and the `TemplateSlug` type lets a mailer be generic over its templates. A send by
slug renders the template's current publication, so `--reference` does not apply, and `--check`
reports drift only when a template's input contract changes. `--by id` stays the default.

The generated file also improves in both modes:

- Its input is always accepted by `email.send`: lists and optional fields compile, and `undefined`
  properties are left out.
- `templateContent` works inside a generic function.
- It matches the repository formatter and passes strict lint configurations, so it no longer needs
  excluding from either.

Regenerate to pick these up; `--check` reports a file from an earlier version as hand-edited.

### Make a brand the default and delete brands from the CLI

`samva brands default <slug>` makes a brand the one bare `samva:brand` and domains without a brand
resolve to. `samva brands remove <slug>` deletes a brand; it asks for confirmation in a terminal and
needs `--yes` elsewhere. The default brand cannot be deleted, so make another brand the default
first. Both take `--dry-run` and `--json`.

## @samva/cli@0.21.0

### Set the organization avatar from the SDK and CLI

`Organization` has `avatarUrl`, the image the organization switcher shows, or `null` when none is
set. `organizations.createAvatarUpload()` returns `uploadUrl`, `maxBytes`, and `contentTypes`: PUT a
PNG, JPEG, or WebP image there with the same credential, then save the returned `src` with
`organizations.update({ avatarUrl: src })`. Pass `avatarUrl: null` to remove it.

`samva org avatar set <file>` uploads an image and saves it in one step, and checks its type and size
before sending it. `samva org avatar clear` removes the avatar.

### Read AI credits in organization usage

Organization usage reports AI credits apart from sending credits: `billing.includedAiCredits`,
`usedAiCredits`, `overageAiCredits`, and `overageAiCost`. Each is `null` when the workspace has no
metered AI plan, and `overageAiCost` is also `null` outside USD. `samva org usage` shows them next to
the sending credits.

## @samva/cli@0.20.0

### Breaking: `templates build` writes `compiled` where it wrote `ir`

A template's compiled form is now called the compiled template. The JSON file that
`samva templates build` writes uses `schemaVersion: 4`, and each template in it carries `compiled`
where it carried `ir`. Read `files[].template.compiled` instead of `files[].template.ir`. The
`buildSchemaVersion` in `samva templates check --json` is 4 as well.

The CLI bundles `@samva/markup` and `@samva/vite` 0.17.2 and their starter.

### The CLI compiles brand footers on one line

The CLI now bundles `@samva/markup` and `@samva/vite` 0.16.0, the release template projects and the
starter pin. Templates it checks and builds render `<BrandFooter />` with the company name, social
links and unsubscribe link on one line and the postal address below.

## @samva/cli@0.19.0

### `samva brands push` checks brand CSS with authoring release 0.15

The CLI now bundles `@samva/markup` and `@samva/vite` 0.15.0, the release template projects and the
starter pin, so `samva brands push` validates brand CSS with the same brand grammar that compiles
your templates' `samva:brand` import.

### Share templates with every namespace from the CLI

`samva templates list --shared true|false` lists only shared or only unshared templates, and each
listed template shows whether it is shared. `samva templates create --shared` creates a template
whose organization-level project is shared from the start, and
`samva templates update <id> --data '{}' --shared true|false` shares or stops sharing a template's
project, which applies to every template in it. A namespace-scoped key reads and sends shared
templates but cannot change them.

### Start a template project from a website

`templates.createFromWebsite` (`POST /v1/templates/from-website`) checks that a website is a public
page that answers, creates a template project, and returns the request that makes the editor's
assistant match the site's look. The assistant proposes a brand, and the brand changes nothing until
you apply it in the editor. A site Samva cannot use creates no project; the `422` message names the
cause: not a web address, not public, no answer, a missing page, refused automated visits, or not a
web page.

`samva templates from-website <url>` does the same from the CLI and prints the editor link.

### Subscribe a webhook to every event Samva delivers

`webhooks.create` and `webhooks.update` in the SDK, and `samva webhooks create` and
`samva webhooks update` in the CLI, now accept `template.registration.updated`,
`flow.registration.updated`, and `whatsapp.number.connected` in `eventTypes`. Before, they
rejected those values even though `@samva/webhooks` types the events, so a webhook's `eventTypes`
can now name every event `@samva/webhooks` verifies.

## @samva/cli@0.18.0

### Template themes use one set of color names and one dark mode block

`samva` now builds templates with authoring release 0.14. Theme tokens are renamed to a shared
vocabulary: `--color-brand` is `--color-primary`, `--color-brand-foreground` is
`--color-primary-foreground`, `--color-surface` is `--color-card`, `--color-muted` (text) is
`--color-muted-foreground`, `--font-body` is `--font-sans`, and `--radius-button` is `--radius`. The
matching utilities move with them (`bg-brand` is `bg-primary`, `text-muted` is
`text-muted-foreground`).

Dark mode has one form: set the same token inside
`@media (prefers-color-scheme: dark) { @theme { --color-primary: ... } }`. `-dark` suffix tokens such
as `--color-brand-dark` and utilities such as `dark:bg-brand-dark` are gone; write `bg-primary` once.
A build now also fails on text or a button whose contrast is unreadable in light or dark mode.

To move an existing project, rename the tokens in `starter.css` and `theme.css`, fold each `-dark`
value into the dark block under the renamed token, and rename the utilities in your templates.
Brands stored in Samva were rewritten to the new names.

### Read a webhook signing secret from the CLI

**Breaking:** `webhooks create` and `webhooks rotate-secret` JSON results no longer include
`displayOnce`. Remove checks for that field; signing secrets can be read again.

Run `samva webhooks secret <id>` to read the current signing secret, its creation time, and the
previous secret's verification deadline when one exists. `--json` returns
`{secret, createdAt, previousExpiresAt}` inside the result envelope. Requires `webhooks:update`.

## @samva/cli@0.17.0

### Mailbox commands take the mailbox ID as an argument

`samva mailboxes` commands no longer accept `--mailbox`. Pass the mailbox ID as the first argument
and the message, action, or endpoint ID after it:

```bash
samva mailboxes threads mbx_... --unread
samva mailboxes read mbx_... msg_...
samva mailboxes reply mbx_... msg_... --text "Thanks"
samva mailboxes send mbx_... --to ada@example.com --subject Hello --text "Hi"
samva mailboxes endpoints add mbx_... --address billing@acme.samva.email
samva mailboxes endpoints update mbx_... mbxep_... --default
samva mailboxes actions approve mbx_... mbxact_... --yes
samva mailboxes quarantine release mbx_... msg_...
```

The same order applies to `endpoints remove`, `actions list|get|cancel|retry|deny`, and
`quarantine list|discard`. `samva mailboxes events` takes any number of mailbox IDs as arguments
(`events mbx_... mbx_...`), or none to follow every mailbox the credential reads. Update scripts that
pass `--mailbox`; the flag is now rejected.

### API keys can be scoped to mailboxes from the CLI

`samva api-keys create` sets mailbox access without `samva api`. `--mailbox-permission
read|update|send|quarantine.read` (repeatable) grants mailbox actions, `--mailbox <id>` (repeatable)
confines them to specific mailboxes, `--send-mode approval` holds each send until a person other
than the key approves it, and `--namespace <id>` confines the key to one namespace. They combine with
`--grant`. `--mailbox` and `--send-mode` need a `--mailbox-permission`, and none of them combine with
`--full-access`.

`samva api-keys update <key-id> --send-mode send|approval` changes a mailbox key's send mode without
a new key; it needs a person signed in with `samva login`. Other access is still fixed at creation.
`--grant mailboxes=...` remains unsupported; use `--mailbox-permission`.

## @samva/cli@0.16.0

### Mailbox commands take a channel

`samva mailboxes create`, `endpoints add`, and `send` accept `--channel email|whatsapp|sms` (default
`email`). On a phone channel `--address` is a number you connected, in E.164 form, and `send` takes
one `--to` number with `--text`, or on WhatsApp an approved `--template <templateId>` with an
optional `--data` JSON object. Free-form WhatsApp text outside the customer's 24-hour window is
refused with `WhatsAppServiceWindowClosedError`; send a template instead.

`samva mailboxes reply` answers a WhatsApp or SMS message on its thread with `--text` or
`--template`, and `--all`, `--html`, and email recipients stay email-only. `mailboxes get`, `read`,
and `threads` print phone endpoints, chat messages (text, media, template), and the thread's channel.
`mailboxes reply --text` now reads the message first to learn its channel.

## @samva/cli@0.15.0

### `samva mailboxes events` reconnects after a dropped connection

A dropped connection no longer ends `samva mailboxes events`. The command reconnects from the last
event it handled, so an event can repeat but none is skipped, and keeps running until you stop it,
the stream's end, or an error that retrying cannot fix, such as a revoked credential or an expired
cursor.

Each reconnect prints one line to stderr. With `--jsonl`, stderr carries a warning envelope and
stdout stays event envelopes only:

```json
{
  "schemaVersion": 1,
  "type": "warning",
  "command": "mailboxes.events",
  "reason": "mailbox_events_reconnecting",
  "message": "Mailbox event stream dropped (closed with 1006). Reconnecting from cursor 42.",
  "details": { "cursor": "42", "attempt": 1 }
}
```

Pass `--no-reconnect` to keep the earlier behavior: the command exits `1` on the first drop and
names the cursor to resume from. `samva extensions dev` reconnects the same way.

### Templates build with authoring 0.13: WhatsApp names come from the handle

`samva templates` bundles `@samva/markup` and `@samva/vite` 0.13.1. `<WhatsApp>` no longer takes
`name`: Samva registers each WhatsApp template with Meta under its handle. A template that still
sets `name` fails with `whatsapp-template-name`; remove the attribute.

### See how a held send was resolved

A send held for approval now tells you how it ended, without polling.

- Every mailbox action carries `resolution`: `outcome` (`approved`, `denied`, or `cancelled`),
  the resolving `actor` (`kind`, `id`, optional `displayName`, and `source`), `resolvedAt`, and
  the denial `reason` (`null` otherwise). It is `null` while the action waits for approval and for
  an action that never needed one.
- A new `mailbox.action.resolved` event fires once when a held send is approved, denied, or
  cancelled, on webhooks, the mailbox event stream, and to extensions that list it in `events`. It
  carries the action and the same `resolution` object. An approved send still publishes
  `mailbox.message.sent` once its email is accepted.
- `samva mailboxes actions get|list|approve|deny` prints the resolution.

Types that list every mailbox event, such as an exhaustive `switch` over `MailboxEventType`, gain
`mailbox.action.resolved`.

## @samva/cli@0.14.0

### Journeys and contact events (preview)

The SDK and CLI now include operations for journeys and contact events. They are not available to
organizations yet: until they are enabled for yours, each call fails with `FlagDisabledError`
(HTTP 403). Guides will follow when they open.

- Journeys: `journeys.create`, `replaceDraft`, `publish`, `pause`, `resume`, `archive`, `stats`,
  `listRuns`, and `getRun`, and the `samva journeys` commands.
- Contact events: `events.create`, `events.batch`, and `contacts.listEvents`, and the
  `samva events send` and `samva contacts events` commands.

## @samva/cli@0.13.0

### Mailbox endpoints

**Breaking:** `samva mailboxes addresses add|remove` becomes `samva mailboxes endpoints
add|update|remove`, and mailbox `--json` output carries `endpoints` in place of `addresses` and
`defaultFrom`.

```bash
# Before
samva mailboxes addresses add --mailbox mbx_... --address billing@acme.samva.email
samva mailboxes addresses remove mbxaddr_... --mailbox mbx_... --yes

# After
samva mailboxes endpoints add --mailbox mbx_... --address billing@acme.samva.email
samva mailboxes endpoints update mbxep_... --mailbox mbx_... --display-name "Billing" --default
samva mailboxes endpoints remove mbxep_... --mailbox mbx_... --yes
```

`endpoints update` sets an endpoint's sender name (`--display-name`, `--clear-display-name`) and
makes it the mailbox's default (`--default`). `samva mailboxes update --data` no longer accepts
`defaultFrom`. `samva mailboxes create --address` is unchanged and creates an email endpoint.

### Set the default sender and default domain from the CLI

`samva email senders set-default <id>` makes a verified sender the organization default, and
`samva email domains set-default <id>` marks a verified domain as the default sending domain. Both
take `--dry-run` and `--json`. `samva email domains list` now shows a Default row for each domain.

**Breaking:** domains no longer carry their own default sender, so `--json` output from
`samva email domains list` no longer includes `defaultSenderId`. The organization default sender is
the only one.

### Manage API keys with `samva api-keys`

`samva api-keys` lists, reads, creates, updates, rotates, and revokes the organization's API keys.
`create` takes `--name`, optional `--description` and `--expires-at`, and exactly one of
`--full-access` or repeatable `--grant <resource>=read|write`. The secret is shown once: `--json`
returns `{apiKey, key, displayOnce, warning}`, so `samva api-keys create ... --json | jq -r .data.key`
yields the key. `rotate` and `revoke` ask for confirmation (`--yes` outside a terminal), and every
mutation supports `--dry-run`.

`samva org current` now works under `SAMVA_API_KEY`: it asks the API which organization the key
belongs to and prints its slug. With `--json` it adds the organization and the key's id and name.

### Call any API endpoint with `samva api`

`samva api <path>` sends an authenticated request to any public API endpoint with the credentials
the other commands use, and prints the response as the API returned it. It takes `-X` for the
method, `-f` and `-F` for string and typed fields (nested `a[b]=v`, arrays `a[]=v`, `@file`, `@-`),
`--input` for an exact body, `-H` for headers, `--paginate` with `--slurp` for lists, and `-i`,
`--silent`, and `--verbose` for inspection. A non-2xx response writes its body to stderr and exits
`4` for 401 and 403, otherwise `1`. Pipe the output to `jq` to filter it.

### Format human output for webhooks, usage, and templates

`samva webhooks logs`, `stats`, `retry`, and `update`, `samva org usage`, and `samva templates get`,
`create`, `update`, `remove`, and `export` print labeled rows in a terminal instead of a raw JSON
document, with the same facts as `--json`. The `--dry-run` previews of `webhooks create|update`,
`templates create|update`, and `mailboxes actions approve|deny` print a one-line summary. Machine
output is unchanged.

## @samva/cli@0.12.0

### Show the webhook signing secret on create

- `samva webhooks create` now prints the endpoint's signing secret, which it showed as
  `<redacted>` before. It is shown once, so store it when you create the endpoint.
- `samva mailboxes actions get`, `cancel`, and `retry` name their own command in `--json` output.

### Create a mailbox from one address and a name

**Breaking:** `samva mailboxes create` takes one `--address` and a `--name`.

```bash
# Before
samva mailboxes create --slug support --name Support --address support@acme.samva.email

# After
samva mailboxes create --address support@acme.samva.email --name Support
```

- `--slug` is optional and defaults to the address's local part. If that slug is taken, pass your
  own.
- `samva mailboxes update --data` and mailbox JSON output use `name` instead of `displayName`.
- Add and remove addresses with `samva mailboxes addresses add` and `samva mailboxes addresses
  remove`. Removing asks for confirmation, or `--yes` outside a terminal.
- Mail from a mailbox with no sender name now shows the mailbox's `name` instead of a bare address.

## @samva/cli@0.11.0

### Request recipient confirmation before subscribing

Use `client.subscriptions.subscribe` or `samva subscriptions subscribe` to send a confirmation email
from your sender. The recipient joins the selected contact group only after confirming the link.
Choose a published template for the confirmation email, or use the default message.

### Breaking: mailbox sends report their progress

Mailbox send commands return a receipt with the send's `state` instead of a sent confirmation, and a
rate-limited or not-yet-ready send is queued instead of failing. Follow it with
`samva mailboxes actions get`. Signed in as a person, stop it before acceptance with
`actions cancel` or resume an eligible ended send with `actions retry`.

### Breaking: separate contact lookup from creation

`contacts.findOrCreate` takes `lookup: { type, value }` instead of competing lookup fields and
returns `{ contact, created }`. Put initial attributes in `create`, including `externalId`,
`identities`, and `profile.customFields`. Existing contacts return unchanged with `created: false`;
use `contacts.update` to change them. Conflicting external IDs or addresses return `ConflictError`
(HTTP 409) and roll back creation.

### Inspect contacts and custom fields

`contacts.list` can select defined custom fields with `fields` and filter one field by JSON scalar
equality with `customField` and `customFieldValue`.

`samva contacts list|get` supports search and custom-field inspection, bounded JSON output, and
streaming list pages with `list --all --jsonl`.

## @samva/cli@0.10.0

### Attach files to an email

`samva email send --attach ./report.pdf` attaches a file; repeat the flag for more. The CLI checks
every file against the attachment limits before sending, and files past the 4 MiB inline limit
upload through media first.

### `samva mailboxes remove`

`samva mailboxes remove <mailbox-id>` deletes a mailbox with its addresses, threads, drafts, and
history; the messages it received stay with the organization. It asks for confirmation in a
terminal, needs `--yes` in automation, and previews with `--dry-run`.

### Follow mailbox send refusal guidance

Mailbox sends and approval execution retain rate-limit retry delays, sender-readiness details, and onboarding review recovery fields in machine-readable errors. Human output names the appropriate wait or review step.

### Upgrade mailbox extensions in place

`samva extensions upgrade <installation-id>` moves an installation to a published version without
replacing its identity or credentials. Preview with `--dry-run`, then explicitly acknowledge every
added permission or event subscription with `--accept-permissions`. `--yes` confirms the change;
it does not acknowledge added grants. Use `--version` to select a target or roll back.

### Inspect and review mailbox work

Manage mailboxes with `get`, `update`, `pause`, and `resume`. Review pending sends with
`mailboxes actions list`, `approve`, and `deny`; decisions require a person signed in with
`samva login` and support confirmation and dry-run previews.

Mailbox and extension human output carries the same facts as JSON, including sending waits,
thread state, message attachments and authentication, quarantine results, installation scope,
and run details. Extension starters write consistently indented manifests, and webhook creation
help uses the API's `eventTypes` field.

## @samva/cli@0.9.0

### Breaking: the mailbox event stream uses pings

The mailbox event stream no longer sends `heartbeat` frames. The SDK and `samva mailboxes events`
now send `{"kind":"ping"}` every 30 seconds, and the stream answers with `{"kind":"pong"}`. Upgrade
the SDK or CLI before you rely on a long-lived stream: an earlier version reads the silence of a
quiet mailbox as a dropped connection and reconnects about every 90 seconds.

If you read the WebSocket directly, send the ping yourself and treat three silent intervals as a
dropped connection. A live stream also receives a `progress` frame carrying the position it has
passed, at most every 5 minutes; resume from it when nothing is pending. Samva now re-checks an open stream's credential every 5 minutes instead of
every minute, so a revoked key can keep receiving events for up to that long.

## @samva/cli@0.8.0

### Mailboxes for agents

`samva mailboxes` creates mailboxes, reads threads, and sends and replies from them.
`samva mailboxes events` follows events live, and `samva mailboxes quarantine` lets you `release` or
`discard` held mail. `samva extensions` scaffolds, runs, publishes and installs mailbox extensions
(`init`, `dev`, `build`, `publish`, `install`, `runs`). See
[Mailboxes CLI](https://samva.dev/docs/mailboxes/cli).

### Breaking: page and date flags

- `--cursor` replaces `--page`, and `--json` prints `{ items, nextCursor }`.
- `--after` and `--before` replace `--start-date`, `--end-date` and `--period`.

### Also new

- **Clearer errors:** messages name the cause and the next step. With `--json`, `reason` is the API
  error name, and a rejected key or missing permission exits with code `4`.
- **Feedback:** `samva feedback send "<message>"` tells our team what went wrong.
- **Templates:** `samva templates` and new template projects use SML 0.12.0.

## @samva/cli@0.7.1

### The CLI bundles authoring 0.11.4

`samva templates` compiles, checks and previews with `@samva/markup` and `@samva/vite` 0.11.4.

### `samva templates check` shows how to upgrade a template

A finding whose code marks a template format the compiler rejects, such as a
`defineEmail` entry, now carries `upgrade`: instructions a coding agent can follow to migrate the
template. Text output prints it after `Fix:`, and `--json` includes it on the finding. `check` now
runs the compiler even when the TypeScript check fails, so these findings appear alongside the type
errors an outdated template also produces.

## @samva/cli@0.7.0

### Start a template project from the gallery

`samva templates init --starter <id>` creates and clones an email project from your chosen gallery starter.
The CLI checks the starter id before creating the project and lists valid email starter ids when it is unknown.
Use `--dry-run` to inspect the creation request without credentials or writes.

## @samva/cli@0.6.1

### Stable Effect 4 support

**Breaking for Effect users:** If you use `samva/effect` or `@samva/webhooks/effect`, upgrade your application's `effect` dependency to `4.0.0` alongside this release. `4.0.0-rc.117` is no longer supported. The Promise SDK and Promise webhook helpers still work without installing Effect.

The Effect SDK preserves the API's string limits for idempotency keys, URLs, template entry paths, and workspace asset paths. The `idempotency-key` header allows at most 255 UTF-16 code units, as counted by JavaScript's `string.length`: 127 emoji plus one ASCII character fits; 128 emoji does not. API limits are unchanged.

The CLI bundles the updated SDK and stable Effect runtime. You can keep your existing commands and configuration.

### Complete JSON output through pipes

Wait for stdout and stderr writes to finish before completing CLI commands, so large JSON results remain valid when piped to tools such as `jq` or captured with shell command substitution. JSON Lines output also waits for each record to finish writing.

### Breaking: supply brand resolution to the authoring toolchain

`@samva/vite` accepts `brandResolver` and `brandPlugin` on the editor plugin and its dev, project,
build, render and export APIs. A brand import without a resolver fails with `brand-unavailable`.
Standalone callers supply a resolver; the package does not read Samva credentials, invoke the
Samva CLI or load Samva brand snapshots. The `offline` option and Samva snapshot helpers move to
the CLI.

`samva templates dev`, `check`, `build`, `render`, `snapshot` and `export` supply the Samva resolver
and brand plugin, preserving live lookup, cached snapshots and brand diagnostics.

## @samva/cli@0.6.0

### Breaking: workspace open and Save pull outside commits

The SDK removes `templates.reconcileWorkspace` and the guest workspace `reconcile` operation.
The hosted MCP tool `templates_reconcile_workspace` is removed. Reopen the workspace to pull
outside commits, then resolve any reported conflicts with the existing conflict-resolution
operation. Save also pulls before validation and commit.

For CLI projects, `git push` is picked up on the next hosted workspace open. No extra synchronization
call is needed.

## @samva/cli@0.5.0

### Breaking: template commands follow the static template compiler; new `dev`, `render` and `snapshot`

Local template commands run the compiler and editor your project installs, so they read
`defineTemplate` files the way a published build does and never run them. A `defineEmail` entry is
reported as an error, and `templates add` and `publish --all` look for `defineTemplate`.

- **`samva templates dev`** starts the local visual editor with no `vite.config.ts`.
  `--dir`, `--port`, `--host` and `--open` are optional; it prints the URL and stops on Ctrl+C. A
  project without `@samva/markup`, `@samva/vite` and `vite` gets the install command.
- **`samva templates render <template> --fixture <name>`** prints the subject, preheader and
  plain-text body of one fixture. `--channel sms|whatsapp`, `--format text|html|json`, `--out`,
  `--locale`, `--time-zone`, `--asset-base` and `--offline` are supported. It exits `1` with located
  findings when the template does not compile, and lists the valid names when the template or fixture
  is unknown.
- **`samva templates snapshot <template> --fixture <name>`** writes full-page PNGs at desktop
  (1280px) and mobile (390px) widths, light and dark, to `.samva/snapshots`. It uses the
  `playwright` your project installs, else a system Chrome or Chromium (or `SAMVA_CHROME`).
- **`--dir` is optional** on `check`, `build` and `export`. Unset scans `templates/` and `emails/`,
  whichever exist.
- **Findings** in `--json` output share one shape across `check`, `build`, `render` and `export`:
  `code`, `severity`, `message`, `file`, `line`, `column`, `range`, and, where the compiler has
  them, `fix` and a machine-applicable `edit`. `check` adds `phase` and `warnings`.
- **`build` artifacts** use `schemaVersion: 3`. Each `files[]` entry carries the template's `ir`,
  `inputSchema`, per-channel `fixtures` and `compatibility` findings; the `preview.kind` `email` and
  `structured` shapes and `compiled` module graph are gone.
- **`export`** also writes `<fixture>.sms.txt` and `<fixture>.whatsapp.json` for templates that
  declare those channels.

### Agents get a contract, a skill and a `templates/` root

- **`@samva/markup`.** Ships `@samva/markup/contract.json` and `generated/reference.md`, generated
  from the compiler: component props, the static-profile forms and the forms it refuses, formatters,
  HTML elements and every diagnostic code with its fix. The `sml` skill ships in the package under
  `skills/sml`. Every compiler finding now comes from one registry of codes
  (`DIAGNOSTIC_CODES`). The generated `sml-*-contract.json` and `sml-*-reference.md` files are
  replaced by these two.
- **Entry root.** New hosted projects, the starter and the gallery use `templates/` as the entry
  root. `emails/` is still accepted for entry paths in the API, the SDK types and the CLI
  (`samva templates add`, `move`, `publish`).

## @samva/cli@0.4.0

### Breaking: `samva templates publish` selects entries, not a template id

A template project holds several emails, and `publish` picks which to publish at one clean, pushed
commit: `samva templates publish emails/reset.tsx` (an entry path or template id), `--all` for
every active template in the project, or no argument for a project with one active template.
`--template-id` and `--entry` are removed; the project comes from `--project-id` or the clone's
`samva.projectId`, and `samva.templateId` and `samva.entryPath` are no longer read.

`--json` returns every entry's result instead of one publication:

```json
{
  "action": "templates.publish",
  "commitSha": "3f9c2e1",
  "publications": [
    {
      "templateId": "tmpl_abc123",
      "slug": "reset",
      "entryPath": "emails/reset.tsx",
      "ok": true,
      "publicationId": "tpub_abc123",
      "status": "published"
    }
  ],
  "unregistered": []
}
```

When any entry fails, the rest still publish, the command exits `1` with `template_publish_failed`
and the same result, and rerunning it is safe. `--all` lists `defineEmail` files that are not
registered in `unregistered`.

### Register and move template entries

`samva templates add emails/reset.tsx` registers another email in the project under its
`defineEmail` id; `--slug` and `--name` choose others, or register an entry before its file exists.
After `git mv`, `samva templates move <old-path> <new-path>` points the template at the new file and
keeps its id, handle, and publications. `samva templates clone` accepts a project id (`tproj_…`) as
well as the id of any template in it.

`samva templates remove` says what it does: it deactivates the template, and its file and
publications remain. Adding the same entry again brings it back.

### Add images and fonts to a hosted workspace

`samva templates workspace add-asset <template-id> <file>` writes a PNG, JPEG, GIF, WebP, or WOFF2
file of at most 1 MiB into the workspace as an unsaved change, at `assets/<file name>` unless
`--path` names another path. `--replace` is required to change a file that already exists.

### Breaking: `samva email design` is `samva brands`

`samva email design pull` and `samva email design push` are removed. An organization's look lives in
brands, which a template imports with `@import "samva:brand";`:

```sh
samva brands list
samva brands pull              # snapshot the default brand
samva brands push brand.css --brand acme --dry-run
```

`samva brands pull [slug]` writes `.samva/brands/<slug>.json`, which `samva:brand` resolves from
when the API is unreachable; it never writes `theme.css`, so keep `.samva` gitignored.
`samva brands push <file>` validates the CSS against the brand grammar first and exits `1` with
`invalid_brand_css` and every finding at `file:line:column`, uploading nothing; otherwise it
replaces the CSS of the `--brand` it names, or of the default brand. `--dry-run` validates without
credentials. Published templates keep their brand until they are republished.

`samva templates export` reads the current directory's `theme.css`, as `check` and `build` do, so a
theme and its `samva:brand` import style the exported HTML.

### Held messages show why they wait

`samva email send`, `samva messages get`, and `samva messages wait` report `waitReason` and
`reviewExpectedAt` in JSON and a `Waiting` line in human output, such as
`content review (expected by 2026-09-27T12:00:00.000Z)`, while Samva reviews a message before it
sends.

### JSON envelopes name nested commands

The `command` field of a `--json` envelope names the full path for `org usage`, `email review`,
`email tracking`, `email domains rotate-dkim`, `email domains custom-tracking`,
`scheduled-messages resume`, and `templates credential`, instead of their parent command.

## @samva/cli@0.3.2

### `samva` no longer reads `.env` from the current directory

Set `SAMVA_API_KEY`, `SAMVA_API_URL`, or `SAMVA_PROFILE` in your environment to use them.

## @samva/cli@0.3.1

### The macOS arm64 binary runs again

`@samva/cli-darwin-arm64` shipped with an invalid code signature, so macOS killed `samva` on
launch. It is now built with a valid ad-hoc signature.

## @samva/cli@0.3.0

### Breaking: profiles no longer carry a target

`samva profile create` drops `--target`. If a command fails with `unsupported_profile_target`,
remove `target` from `~/.config/samva/config.json`; use `--api-url` or `SAMVA_API_URL` for a
non-production API.

## @samva/cli@0.2.1

### Name the flag behind a gated refusal

A call refused by a feature gate printed the operation prefix and a dangling colon. It now reads
`Could not send message: feature flag 'sms' is disabled`, so the flag to enable is in the line you
already read.

## @samva/cli@0.2.0

### Breaking: check, publish and export executable email templates

Email projects now use default-exported `defineEmail` objects with an input schema, named fixtures
and `render(input)`. Upgrade the CLI to 0.2.0 and the project's `@samva/markup` and `@samva/vite`
dependencies to 0.2.0, update email imports to the new `/email` runtime and components, and regenerate
the project lockfile. Replace old function-based email entries before checking or publishing.

- `samva templates check` type-checks the project and validates compiled fixtures, reporting source
  locations and email-client diagnostics. `--watch` streams bounded JSONL observations and keeps
  feedback current as source changes.
- `samva templates build` writes a reusable JSON build artifact.
- `samva templates export` renders local fixtures to HTML, text and assets with a catalog; it does
  not export hosted SML snapshots. `samva templates pull` is removed; use `samva templates clone`
  and ordinary Git for hosted project source.
- `samva templates publish` publishes a clean commit as an immutable executable with its input
  contract and locked dependencies. Republish migrated projects and update old publication references.
- `samva templates types` generates typed caller inputs and template references from the hosted
  catalog. `samva templates types --check` detects catalog drift in CI.

Sends support exact `email.publicationId` selection or latest-compatible `email.inputContractId`
selection alongside `email.templateId`. Source workspace commands expose revision-aware editing
and checking through the same authoring operations used by the hosted editor.

### Name the layer behind a 500, 502, or 504

A `500` used to arrive with an empty body, so the SDK surfaced it as a generic transport error and
the CLI printed a bare status. It now carries the same flat `InternalError` body every other API
error uses, so `samva` throws the typed, retryable `InternalError` and the CLI prints its message.

A `504` now carries a `GatewayTimeoutError` body and a `Retry-After` header instead of nothing, so a
client can tell a request that ran out of time from one that was refused.

Both responses also carry `x-samva-error-layer`, naming `sql`, `deadline`, or `provider` — the
database, the API's time limit, or a service Samva calls. See the
[error reference](https://samva.dev/docs/developers/error-reference) for the retry guidance.

### Identify first-party API clients in developer logs

The TypeScript Promise and Effect SDKs now identify their surface and package version on API
requests. The Samva CLI identifies itself as the outermost caller, so developer logs and operational
telemetry can distinguish CLI traffic from direct SDK use.

### Make sender lifecycle operations replay-safe

Sender creation now supports stable idempotency keys and reports provider provisioning separately
from mailbox verification. Sender deletion remains observable until provider cleanup finishes, and
the CLI now displays the provider lifecycle for sender records.

## @samva/cli@0.1.2

### Stage sending domains before provider verification

Email domains now expose exact DNS instructions and a typed verification lifecycle before provider provisioning begins. SDK and CLI consumers can read stored verification state and explicitly advance verification without a read causing provider mutations.

## @samva/cli@0.1.1

### Release the 0.1.1 package family

`@samva/cli` publishes with the SDK, webhook verifier, markup compiler, and Vite plugin at 0.1.1.

The selector package has no ordinary npm runtime dependencies. It ships a bundled JavaScript
fallback and optional `@samva/cli-*` native packages. `@samva/cli` is published on npm. The current
Tegami plugin does not attach CLI binaries to GitHub Releases.

The selector prefers the matching macOS or Linux executable. If npm omits optional packages, it
runs the bundled JavaScript when Bun is installed.

CLI validation for templates, webhooks, and email tracking uses the same OpenAPI schemas as the
public SDK.

## @samva/cli@0.1.0

### The first send

This is the first public release of the Samva CLI.

`@samva/cli` drives the Samva email platform from the terminal. That selector package is published
on npm.
