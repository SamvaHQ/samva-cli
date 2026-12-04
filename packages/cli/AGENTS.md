# Samva CLI consumer guide

Use `samva --help` and `samva <command> --help` as the command contract. `--help --json` (or
`--jsonl`) prints that contract as one result envelope: `data` carries `description`, `usage`,
`flags`, `globalFlags`, `args`, `subcommands`, and `examples`. For automation, prefer
`SAMVA_API_KEY`, `--json` for one bounded result, and `--jsonl` with `--all` for streamed lists.
Machine-readable results go to stdout; warnings and typed errors go to stderr. Error envelopes carry
`schemaVersion`, `type`, `command`, `reason`, `message`, and optional `next`. For API failures,
`reason` is the API `_tag`, `status` is the HTTP status, and `details` preserves the public error
fields. Follow `next` and fix `details.fields` before retrying. API 401 and 403 exit with code `4`;
other operational failures exit with code `1`. Human mode prints the same message and recovery step.
Text help marks required flags with `(required)` and every `--yes` as required outside a terminal.
Commands take ids, never slugs; an argument that is not an id fails with the command that lists them
(`samva mailboxes list` for a mailbox id), in `next` and on the `Try:` line.

Every public operation has a command. Discover derived commands with `samva --help` and inspect
their arguments with `samva <group> <operation> --help --json`. Derived commands turn path
parameters into positionals and scalar inputs into flags. Repeat an array flag once per value.
For a nested payload, pass the complete JSON with `--data '<json>'`, `--data @payload.json`, or
`--data -` for piped stdin. Supply the body through either `--data` or individual payload flags.
Unknown fields fail before any request. Use `--all --jsonl` for every page, `--dry-run` to preview
the request and body without credentials, and `--yes` to confirm destructive actions in automation.

`samva api <path>` calls any public endpoint directly with the CLI's
credentials (`SAMVA_API_KEY`, or the signed-in profile and its organization) and already prints
the API's JSON. Drop `--json` and `--jsonl` (exit `2`). The path is relative to the API URL
(`email/domains` and `/v1/email/domains` are the same
request); a full URL is refused so credentials reach only the selected API URL, and redirects are not
followed. The method is `GET`, or `POST` once a field or `--input` is given. `-f` adds a string field,
`-F` a typed one (`true`, `false`, `null`, integers, `@file`, `@-`), `a[b]=v` nests, `a[]=v` appends;
on a `GET` or with `--input` fields go to the query string, and a `POST`, `PUT`, or `PATCH` with
neither sends `{}`. `--paginate` follows `nextCursor` through
the `cursor` query parameter and prints one page per line, `--slurp` one JSON array. A non-2xx
response writes its body to stderr and exits `4` for 401 and 403, otherwise `1`. Pipe to `jq`; there
is no built-in filter.

`samva api-keys` manages the organization's keys: `list`, `get`, `create`, `update`, `rotate`, and
`revoke`. `create` takes `--name` and either `--full-access` or restricted access built from repeatable
`--grant <resource>=read|write` and mailbox access: repeatable `--mailbox-permission
read|update|send|spam.read`, optionally narrowed to repeatable `--mailbox <id>` (default:
every shared mailbox the owner reaches; personal mailboxes require an explicit ID).
`--namespace <id>` confines a restricted key to one namespace.
Passing no access, or both
`--full-access` and restricted access, exits `2`, as does `--mailbox` without a
`--mailbox-permission`. `--description` and `--expires-at` are optional. `update` renames a key
or sets its description; a key's access is fixed at creation. The API refuses a key with more access than the
caller holds. `create` and `rotate` return the secret once: `--json` carries `{apiKey, key,
displayOnce, warning}`, so `samva api-keys create ... --json | jq -r .data.key` yields the key, and
human mode prints it to stdout with the warning on stderr. The JSON holds the secret, so write it
straight to a file or secret store and keep it out of logs and tool output; revoke a key that was
printed. `rotate` and `revoke` require
confirmation (`--yes` outside a terminal), and every mutation supports `--dry-run`. Under
either `SAMVA_API_KEY` or OAuth, `samva org current` reads `GET /v1/whoami` and prints the resolved
organization slug and hosted mail domain. `--json` includes `organization.hostedMailDomain` and the
credential identity. Scripts capture the slug with
`org_slug=$(samva org current --json | jq -r .data.activeOrgSlug)`, since human output contains
labelled fields. Use the hosted domain for mailbox addresses; it can differ from the slug.

`samva agents list` lists hosted agents, optionally filtered by `--namespace`; `create <name>`
starts an unpublished draft, with optional `--setup-job support|store|booking` and `--namespace`.
`get <agent-id>` shows identity, revision, publication, pauses, and spend; `--json` includes the full
agent and its draft. Save a definition with `samva agents get <agent-id> --json | jq .data.draft >
draft.json`, edit it, then run `samva agents draft replace <agent-id> --revision <revision> --file
draft.json` (`--file -` reads piped stdin). Replacement takes the revision from the last read and
replaces the whole draft; a stale revision returns HTTP 409. The result includes the new revision.
`publish <agent-id> --revision <revision>` publishes that draft; without `--revision`, it reads the
agent first and publishes its current revision. An identical draft reports that nothing was published.
`update <agent-id>` accepts `--name`, `--monthly-spend-cap <dollars>` in whole cents, or
`--remove-spend-cap`; these changes take effect without publishing. No fields, or both spend-cap
flags, exits `2`. `tests rerun <agent-id> --data '<draft JSON>'` compares saved-test decisions with
the published agent; the JSON contains `name` and `definition`. Every agent mutation supports
`--dry-run` without API requests, and `--json` returns the complete result in `data`.

`samva webhooks secret <id>` reads the current signing secret with `webhooks:update` permission.
Human output includes the secret, its creation time, and when the previous secret stops verifying
if one exists. `--json` returns `{secret, createdAt, previousExpiresAt}` inside the result envelope.
`create` and `rotate-secret` return readable secrets too; retrieve them again with `secret <id>`.
Their JSON results contain `secret` and `warning` (`create` also includes `endpoint`).

`samva templates export --out <dir>` renders every local template's fixtures to HTML
and text with the asset manifest, needing a Samva credential only to resolve a live `samva:brand`; `--asset-base <origin>` is for an
export that will be delivered, which cannot carry a relative reference.
`samva templates share-link create <project-id> [--slug <slug>]` exports the latest Save as a
share link and prints its link. The slug defaults to the slugified project name and accepts 3–60
lowercase letters, digits, or hyphens. `update <project-id>` replaces the snapshot at the same link;
`get <project-id>` returns the link, view and open counts, and update time (`null` in JSON when
absent). `rename <project-id> --slug <slug>` breaks the old link without redirecting it.
`delete <project-id> --yes` disables the link while leaving opened copies intact. Every mutation
supports an offline `--dry-run`; `--json` carries the complete result. A taken slug returns
`SlugTaken` with a suggestion; choose the next slug explicitly.

`samva templates check --watch` is the continuous authoring gate. Human mode prints observations;
machine watch output uses `--jsonl`. `--json` remains one-shot.
Use `samva logs -f --jsonl` to follow message log events. The CLI prints recent lines, then
streams a JSON object per new line and reconnects from the last stream position. Ctrl+C exits 130.
For older events, use `samva logs --since <time>`.

`samva mailboxes events` is a stream: human mode prints one raw record per line, `--jsonl` one result
envelope per event, `--quiet` nothing, and `--json` is refused (exit 2) with a pointer to `--jsonl`.
A dropped connection reconnects from the last handled cursor, so an event can repeat but none is
lost; each reconnect is one stderr line in human mode and one `type: "warning"` envelope
(`reason: "mailbox_events_reconnecting"`, `details.cursor`, `details.attempt`) in `--jsonl`, never a
stdout record. `--no-reconnect` ends the command on the first drop, exit `1` with the last cursor.
A close that retrying cannot fix (`4401`, `4403`, an expired cursor) still ends the command.

The developer loop for a template project is `samva templates dev` (the local visual editor, no
`vite.config.ts`), `check` (type-check, compile, and render every fixture), `render <template>
--fixture <name>` (subject, preheader, and plain-text body; `--format html`, `--channel sms|whatsapp`),
and `snapshot <template> --fixture <name>` (desktop and mobile PNGs, light and dark, in
`.samva/snapshots`, needing `playwright` in the project or a system Chrome; imported images come
from the project's own files unless an HTTPS `--asset-base` is given). The commands run the project's
installed `@samva/markup` and `@samva/vite`, which must be on the release line the CLI drives; any
other line stops with the `npm install` command that fixes it. With `--json`, every
finding carries `code`, `severity`, `message`, `file`, `line`/`column`, `range`, and, where the
compiler has them, `fix`, a machine-applicable `edit`, and `upgrade`, the instructions for migrating
a template written in a format the compiler rejects. Templates live in `templates/` and
`emails/`; a template is a `.tsx` file that default-exports `defineTemplate`, and the compiler reads
it without running it.

`samva email send` and `samva scheduled-messages create` take `--from <address>` (a verified sender or
any address on a verified domain) and `--from-name`; omitted, the send uses the default sender, else the
only verified sender, and otherwise fails with `FromAddressRequiredError` (`422`, with
`verifiedDomains` and `addresses`; the next step names the first address). A new organization whose only sending identity is a hosted mailbox address has no
default sender, so its examples pass `--from` on that domain. `--from-name` without `--from` exits `1`.

`samva email send --attach <path>` (repeatable) attaches local files; the filename is the basename and
the content type comes from the extension (`application/octet-stream` when unknown). The CLI reads
and budget-checks every file before any request (at most 10 files, 25 MiB each and in total) and
exits `2` naming the path or limit. Past the 4 MiB inline limit, the largest files upload through
`/v1/media` first and travel by `mediaId`; the send's retries reuse them, and rerunning the command
uploads again. `--dry-run` lists each attachment and uploads nothing.

`samva email send --header 'Name: Value'` (repeatable) sets `email.headers`. The name is the text
before the first colon and the value is the rest, both trimmed. A pair with no colon, no name, or
no value exits `2`. Reserved names and size limits are rejected by the API.

`--publication-id` and `--input-contract-id` on `email send`, `scheduled-messages create`, and
`campaigns create`/`update` choose which publication a template send renders: one exact publication,
or the newest publication that still validates input identically. They are mutually exclusive and
each requires `--template-id`, because a reference is a statement about one template's history.

`samva templates list --shared true|false` filters by whether the template's project is shared with
every namespace, and every listed template reports `shared`. Sharing belongs to an organization-level
project: `templates create --shared` shares the new project and refuses a namespace (exit `2`), and
`templates update <id> --data '{}' --shared true|false` shares or unshares the project for every
entry in it. `--shared` that disagrees with `shared` in `--data` exits `2`. A namespace-scoped key
lists, reads, and sends shared templates but gets 403 changing them, and the API refuses moving a
shared project into a namespace.

`samva templates workspace <open|diff|patch|add-asset|check|fixture|save|history|publish>` is the
hosted project workspace over the CLI, for a caller with no clone: an agent in a sandbox, a CI job,
a script. Core authoring operations share the API with hosted MCP. Conflict resolution and
workspace restore are available through MCP and the API; `add-asset` has no MCP twin, because a
chat client holds no file bytes to send. Every subcommand prints its complete
result as JSON because these outputs — revisions, digests, diagnostics — are inputs to the next
call. `open` returns the revision every other subcommand is fenced to; a workspace that moved refuses
them, and reopening is the recovery. The reads (`diff`, `check`, `fixture`) fence to the current
revision when `--revision` is omitted. A source that does not build is a successful call carrying a
null declaration and located findings, not a failed one. `add-asset <template-id> <file>` writes one
image or font as unsaved bytes at `assets/<file name>` unless `--path` names another project path;
`--replace` is required to change a path that already holds a file. The Git commands remain the way
to author a project you have cloned.

`samva brands pull [slug]` writes the brand snapshot `.samva/brands/<slug>.json` that the CLI
resolves `samva:brand` from offline; bare `pull` snapshots the default brand, and `theme.css` is
never written. Keep `.samva` gitignored. `samva brands push <file>` validates brand CSS locally,
exits `1` with located findings when it is outside the brand grammar, and otherwise replaces the
CSS of the brand `--brand <slug>` names, or of the default brand; `--name` also sets its display name. `--dry-run` validates offline.

`samva templates types --out <file>` writes one TypeScript module from the authenticated template
catalog: the input each published template accepts, and the reference a send carries. The default
reference is each template's current publication, so a generated file keeps sending the same
message until it is regenerated; `--reference contract-latest` follows new publications while the
input contract holds. `--by slug` writes the helper for callers that send by template slug: it
returns `{ templateSlug, templateData }`, renders the template's current publication (the API takes a
publication or contract reference only beside a template id), types the input from the current input
contract, and refuses `--reference`. Both modes export `TemplateSlug`, and `templateData` is typed to
what `email.send` accepts. `--check` writes nothing and exits `1` when the file no longer describes the
catalog, naming what moved. A schema the generator cannot express as a checking type is refused
with the template and the JSON pointer rather than generated as `unknown`.

`samva newsletters issues` edits a newsletter's shared Markdown workspace. Commands return the complete JSON
result, including the revision or saved commit the next fenced operation consumes. Read the latest
revision with `list` or `open`, name it with `--revision` for edits, and use `save` to obtain the
commit for a campaign's `--issue-path` and `--issue-commit`. Creating or updating a draft does not
send email.

`samva newsletters domains list <newsletter-id> --limit 20 --cursor <nextCursor>` discovers
archive domains. It returns `{ items, nextCursor }`; omit `--cursor` for the first page. `domains get`
rechecks one domain's DNS and certificate status.

`samva templates suggest <brief>` ranks the gallery designs that fit a brief (three, with a
`reason` each, and a `recreation` match when the brief names a company). `samva templates
from-brief <brief>` creates the project from the top design, or from `--gallery-template <id>`, and
prints the design it started from, a recreation note, and the dashboard editor link, which opens the
template assistant with the brief (`ask`) ready to send; `--json` prints `template`, `startedFrom`,
`alternatives`, `recreation`, `ask`, and `editorUrl`. A named company's email starts from Samva's recreation of it, or from that
company's other recreation for its look; with none it starts from the closest design.

`samva templates init --name <name>` creates a starter-backed Artifact project (`--gallery-template <id>` picks the gallery design) and clones its Git
repository. `samva templates clone <project-or-template-id>` clones an existing project. Both configure a
repository-local credential helper that exchanges Samva authorization for a short-lived,
repository-scoped credential; the token is never stored in the remote URL or Git config. Normal
`git fetch`, `git pull`, `git add`, `git commit`, and `git push` remain the synchronization commands.
A pushed commit is picked up on the next hosted workspace open; independent draft edits rebase,
and overlapping edits produce explicit conflicts.
Git runs that helper as the CLI that wrote it (`runningCliWords`), then `samva` from `PATH`, then
`bunx --bun --silent @samva/cli`, so it needs a CLI that is signed in or has `SAMVA_API_KEY`. A
failing helper prints one stderr line naming itself and the binary it ran before Git reports `could
not read Username ... Device not configured`.
Install from the project's lockfile (`bun install --frozen-lockfile`; `bun.lock` is its only tracked lockfile) before `samva templates check` or `samva templates build`, then
publish a clean, pushed commit with `samva templates publish`. Publish checks that the selected
commit is an ancestor of the fetched `origin/<default-branch>` and creates an immutable receipt; it
does not push or rewrite history. A project holds several emails: `samva templates add
<templates/x.tsx>` registers another entry under its `defineTemplate` id, `samva templates publish --all`
publishes every entry at one commit and exits non-zero if any failed, and `samva templates
move <old> <new>` follows a `git mv`. The CLI loads the project's installed authoring toolchain so its
compiler and editor versions stay pinned by the project lockfile.
Template authoring commands run that toolchain under Node.js and name the Node.js version they need
when it is missing; other CLI commands are self-contained.

`@samva/cli` ships the JavaScript implementation and its runtime dependencies. Its launcher prefers
the matching platform-specific `@samva/cli-*` executable and falls back to the packaged JavaScript
CLI through Bun when npm omits optional dependencies. Depend on `@samva/cli`, never a native
artifact directly.

Keep Samva brand resolution in the CLI and pass `samvaBrandPlugin` to the project's authoring
toolchain, so standalone `@samva/vite` stays independent of Samva authentication and storage.
Standalone callers supply their own resolver. The README owns resolution order and configuration.

`samva mailboxes` reads and sends as a mailbox. Commands that take IDs put the mailbox ID first,
as in `endpoints update <mailbox-id> <endpoint-id>`. `read` and `reply` also accept Samva Mail
thread links. The link selects its organization for that command, and an API key can only follow a
link for its own organization. `events`
takes any number of mailbox IDs, or none for every mailbox the credential reads. `needs-you` and
`all-threads` span accessible mailboxes without a positional mailbox ID. `list` pages with
`--limit`, `--cursor`, `--after`,
and `--before`. `create --address <address> --name <name>` makes a mailbox with one email endpoint; the address is
a full address on the hosted domain `org current` prints (`organization.hostedMailDomain` in
`whoami`), and the slug defaults to the address's local part, so a slug alone is never an address.
A collision asks for `--slug` rather than suffixing.
`get <id>` inspects a mailbox; `update <id> --data <JSON-or-@file>` changes
`name` or `metadata` (merges by key, `null` deletes a key); a mailbox's endpoints, their
sender names, and its default are `endpoints add|update|remove`. `pause <id>`
stops sending and receiving, and `resume <id>` resumes without backfilling mail received while
paused. These mutations support `--dry-run`. `remove <id>` deletes a mailbox (`--yes` outside a terminal, `--dry-run` to
preview), `threads` searches and returns thread ids (`thread_...`), `list-thread-messages <mailbox-id>
<thread-id>` returns that thread's `msg_...` IDs. `read <link>` or `read <mailbox-id> <thread-id>`
prints a conversation with untrusted bodies marked. `read <mailbox-id> <message-id>` prints one
message. `--json --all` follows every thread page in one result. Both modes return the Mail URL,
and `--web` opens it unless `--no-input` is set.

`send --draft` and `reply --draft` save drafts and return their IDs and URLs. A reply from a thread
link answers the latest incoming message. If the thread is too long for link lookup, pass the
mailbox ID and message ID directly. For email reply drafts the API fills in recipients and subject,
and `--all` includes the other recipients. Use `--dry-run` to preview a draft request.
`send` and `reply` take `--idempotency-key` for immediate sends.
`create`, `endpoints add`, and `send` take `--channel email|whatsapp|sms` (default `email`); on a
phone channel the address is a connected number in E.164 form, and `send` takes one `--to` number
with `--text` or, on WhatsApp, an approved `--template <templateId>` with `--data`. `reply` answers a
WhatsApp or SMS message on its thread; a bare `--text` reply reads the message first to learn its
channel. Free-form WhatsApp text outside the customer's 24-hour window fails with
`WhatsAppServiceWindowClosedError`; send a template. These commands call the API directly.
`mailboxes spam list` pages through held malware metadata. Its `--after` and `--before` filters
apply to when the message was held. `mailboxes spam discard` takes the held message’s `id` and
requires a person signed in with `samva login`. Discard requires confirmation (`--yes` outside a
terminal) and supports `--dry-run`. To recover readable Spam, move the thread to Inbox.
`actions list <mailbox-id>` filters by `--state` and pages with `--limit`, `--cursor`, and
`--all --jsonl`. Read the action with `actions get` or `needs-you` and review its decision before
approving or denying. `actions approve <mailbox-id> <action-id> --review-round <observed-round>`
and `actions deny <mailbox-id> <action-id> --review-round <observed-round> [--reason <text>]`
require the observed decision's positive `reviewRound`, a person different from the proposer, and
confirmation (`--yes` outside a terminal); both offer `--dry-run`. A stale round returns `409`.
Refresh the action and review the new decision before deciding again; never default the round or
silently substitute the latest value.
`actions cancel <mailbox-id> <action-id>` and `actions retry` need a permitted person signed in with
`samva login`; an API key is refused with `403`, so an automation cannot cancel or retry its own
send. A send held by email onboarding review stays `queued`; `samva email doctor` and
`samva email review status` report the review. To confirm a send landed, poll `actions get
<mailbox-id> <action-id> --json` until `state` is `completed`, `notSent`, or `uncertain`, within the
receipt's `executeUntil`; a `queued` action has no `messageId`, and an accepted one names it in
`send.messageId` and its thread in `send.threadId`, which `list-thread-messages` lists. A thread a
send started stays in the `sent` folder when replies arrive, so `threads --folder inbox` omits it;
omit `--folder` and pass `--unread` to find replies (`--folder` takes `inbox`, `assigned`, `pending`,
`sent`, `archived`, `trash`, or `spam`).
Human mailbox results retain the same facts as JSON: mailbox endpoints (channel, address,
sender name, default), thread state and activity, message bodies, attachments, authentication and actor,
receipt waits and skipped recipients, and held-mail results.
`samva mailboxes events` reads the SDK event stream, which reconnects (`--no-reconnect` turns that
off), and prints one record per event, `{cursor, id, event}` (`--jsonl` wraps each in a result
envelope, `--quiet` prints none, `--json` is refused). A refusal, or a drop under
`--no-reconnect`, ends the command with the server's `_tag` as
the error `reason`, its `status` and `details`, and a `Try:` line; the last handled cursor, which
`--cursor` resumes from, goes to stderr in human mode and into `details.lastCursor` otherwise.
401 and 403 exit 4. An expired
cursor exits 1 and the next step is to start without `--cursor`. Ctrl+C exits cleanly.

`samva subscriptions subscribe` requests one email confirmation with `--email`,
`--topic-id`, and `--from`. Optional flags record signup context or select a template. A successful
receipt means the request was accepted; the contact and subscription are created after recipient
confirmation on the hosted page.

`samva topics` manages topics with `list`, `get`, `create`, `update`, `remove`, and `default`.
`subscriptions list <topic-id>` pages explicit records; `subscriptions check` resolves effective
status, including defaults, for exactly one `--contact-id`, `--email`, or `--phone` and `--channel`.
`subscriptions set <topic-id> --channel email --status subscribed|unsubscribed` writes explicit
status for repeatable `--contact-id`, `--email`, or `--phone` values, with optional `--source`.
Mutations support `--dry-run`; removal requires `--yes` outside a terminal. `--all --jsonl` streams
subscription pages. `samva campaigns report <campaignId> <runId>` shows an email run’s recipient report,
including delivery outcomes, replies, topic unsubscribes, and skip reasons. Opens and clicks are
directional unique-recipient counts with machine observations excluded; `--json` preserves the
`engagement.measurement` marker.

`campaigns create` requires `--topic-id`; replacing an audience with
`campaigns update` also requires it. `email send --topic-id` and `scheduled-messages create --topic-id` select the topic for that send.

`samva whatsapp status` lists connected numbers with verification and credential status, the default
marker, activity, quality, and messaging tier and limit. `--page` and `--limit` select a bounded page;
`--json` returns `{items, pagination}` inside the result envelope, using the API field names.
An empty organization succeeds with no items; human output points to the dashboard or
`samva whatsapp setup-links create` to connect a number. `samva whatsapp message status <id>` reads a WhatsApp message's
lifecycle status and waiting reason; `--json` returns `{id, channel, status, waitReason,
reviewExpectedAt, createdAt, updatedAt}`. An id belonging to another channel exits `1`.
`samva whatsapp send` addresses one recipient, `--to <E.164>` or `--contact <contact_…>`, and
`--conversation <conv_…>` records the send in that conversation. A conversation or contact in a
namespace places the send there, so it leaves from that namespace's default number; without one, an
organization key sends from the organization-level default and fails with a `ValidationError` when
the organization's numbers all sit in namespaces.

`samva email receiving update <domain-id>` sets or clears catch-all destinations atomically.
Use `--endpoint <id>` or `--clear-endpoint` and `--unknown-recipient-mailbox <id>` or
`--clear-unknown-recipient-mailbox`. Omitted destinations remain unchanged. Clearing the webhook
restores forwarding-rule and mailbox routing; the unknown-address mailbox applies only without a
webhook. `--dry-run --json` previews the request without credentials or API calls.

`samva policies get <kind> <id>` reads a policy for `organization`, `mailbox`, or `apiKey`.
`samva policies set <kind> <id> --data '<json>'` replaces its complete `presets`, `rules`, and
optional `instructions`. With `--if-version`, `set --dry-run` and `clear --dry-run` preview the
complete request without credentials or API calls. Without an explicit version, a preview needs
an authenticated read of the current policy. Rules supply exactly
one of `decide` (a default) or `atLeast` (a binding floor). `get` returns a flat snapshot with
`version` (`0` when unset). `set` and `clear` read the current version before writing unless
`--if-version <observed-version>` pins a snapshot you already read. Every replacement and clear
returns the next snapshot; clearing keeps the counter. On `409`, reload and review before editing
again, never automatically retry stale full configuration with a newer version. The API checks
authority for each scope.
`mailboxes needs-you` includes every held action, its decision, and counts under `counts.heldActions`.
`mailboxes actions approve ... --review-round <observed-round> --edit-text '<text>'` approves
replacement message text with the same required review identity.

`samva templates delete <id> --dry-run` previews permanent template deletion; `--yes` deletes it.
`samva templates projects delete <id> --dry-run` lists every visible template the project deletion
removes; `--yes` deletes the project and its entries, repository and workspace. References block
deletion with `TemplateInUseError` (409) and reference kinds and ids; remove those references first.
Sent-message history retains its snapshots. External object cleanup retries durably.

`samva email domains add --domain example.com --shared` shares an organization-level domain and
its senders with every namespace. `domains list --shared true|false` filters sharing; `domains update
<id> --shared true|false` changes it. Namespaced callers can read and send through shared domains,
but organization-level access is required to change them. Unsharing is refused while a namespace
uses one of the domain's senders as its default; select another sender first with `email senders
set-default <id> --namespace <namespace-id>`.

`samva org invite <email> --mailbox-address <address>` invites a teammate with `--role member|admin|mail_user`
(default `member`). `--namespace <id>` restricts their membership and personal mailbox to one namespace;
add a usable domain there or share an organization domain first. `--dry-run` prints the invitation without sending it, and `--json`
returns the API invitation in the result envelope. The caller needs unrestricted organization
administration authority.

`samva mailboxes import <mailbox-id> <path>` uploads a plain mbox, an Apple Mail `.mbox` package,
or a directory tree of packages into an existing mailbox as history. `--dry-run` lists archives
without uploading; otherwise the command waits for each job and prints imported, duplicate,
spam/trash, and failed counts. `--json` returns `{items, files, skippedEmpty}`: `items` holds one job summary, `files` records
source paths with Apple `tableOfContents` detection and flag-fallback warnings, and `skippedEmpty`
lists empty Apple packages. Every nonempty package uploads into the same queued job before the
command starts it once, so its counts cover the whole tree. Apple packages stage Inbox, Sent/Sent
Messages, Archive, then other mailbox paths, sorted by path within each group; the first copy owns
initial placement and flags while same-import copies add labels. Apple package paths become labels; the
sidecar's flags are not reliably decoded, so MIME flags apply and the default is read/unflagged.
`import-status <mailbox-id> <import-id>` reads progress and failure reasons. A failed job or failed
messages exit `1`, preserving structured results. An import whose archives total more than twice
the organization's remaining mailbox storage is refused while registering uploads, before any bytes
upload: the error has `reason` `PaymentRequiredError`, `status` `402`, and `details.resource`
`mailbox_storage`, and the command exits `1`. Repeating an export deduplicates messages within
the mailbox. Importing emits no live-mail events or notifications.

`samva agents init <dir> --name <name>` scaffolds an explicit `agent.ts` declaration, Markdown
instructions and skills, a tool, and an eval under `evals/`. Register each imported value in
`defineAgent`; paths do not discover behavior. `build [dir] --entry agent.ts --out dist/agent.js`
bundles one self-contained ES module with Markdown text imports. `info [dir] --entry agent.ts`
reports the validated manifest, declared tools, skills, events, schedules, digest, and coded
diagnostics; invalid projects exit nonzero, with diagnostics preserved in `--json` results.
Both commands evaluate the project's top-level declaration locally; run them only on source you
trust. They do not invoke tool, event, or schedule handlers. Tools explicitly declare `replay`
and may declare `approval`; Samva's stricter policy floors still apply.

`samva agents publish <agent-id> --dir <dir> [--entry agent.ts]` builds and publishes the module
through `/v1/agents/{id}/versions`. `--revision <observed-revision>` fences publication; when
omitted the CLI reads the current revision once. `--dry-run` builds and validates locally
without authentication or HTTP calls. Omitting `--dir` preserves draft publication. Local
agent development against the host is a separate capability.

`samva brands create <slug> --name <name> [--css-file <path>]` creates a named brand;
`samva brands default <slug>` selects the organization default. `samva templates families`
provides `list [--limit <n>] [--cursor <cursor>]`, `get <id>`, `create --name <name>`,
`attach <id> <template-id>`, and `detach <id> <template-id>`. Detach supports `--dry-run`
and requires `--yes` outside a terminal. Family members publish independently; each WhatsApp
member needs its own registration and approval. `templates suggest` and `templates from-brief`
accept `--channel email|whatsapp` (default email). All commands accept `--json`.
