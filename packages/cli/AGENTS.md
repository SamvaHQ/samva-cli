# Samva CLI consumer guide

`samva <command> --help` is the per-command contract: flags, constraints, result shapes, and the
refusals and exit codes particular to that command. `--help --json` prints it as one result
envelope whose `data` carries `description`, `usage`, `flags`, `globalFlags`, `args`,
`subcommands`, and `examples`. This guide holds what spans commands.

## Output, errors, and exit codes

For automation, prefer `SAMVA_API_KEY`, `--json` for one bounded result, and `--jsonl` with `--all`
for streamed lists. Results go to stdout; warnings and typed errors go to stderr. Error envelopes
carry `schemaVersion`, `type`, `command`, `reason`, `message`, and optional `next`. For API
failures, `reason` is the API `_tag`, `status` is the HTTP status, and `details` preserves the
public error fields. Follow `next` and fix `details.fields` before retrying. Usage errors exit `2`,
API 401 and 403 exit `4`, a timed-out wait exits `124`, and other failures exit `1`, even when a
result was printed. Human mode prints the same message and recovery step. Text help marks required
flags with `(required)` and every `--yes` as required outside a terminal.

Use IDs for resource arguments. `samva org use <slug>` selects an organization by slug. For a mailbox ID, run
`samva mailboxes list`. An invalid ID points to the list command in `next` and on the `Try:` line.

Every public operation has a command; derived commands turn path parameters into positionals and
scalar inputs into flags, and an array flag repeats once per value. Pass a nested payload whole with
`--data '<json>'`, `--data @payload.json`, or `--data -` for stdin, or use individual payload flags,
not both. Unknown fields fail before any request. `--dry-run` previews the request without
credentials, and `--yes` confirms destructive actions in automation. When no command fits,
`samva api <path>` calls the endpoint with the same credentials; its help owns the rest.

Secrets that `api-keys create`, `api-keys rotate`, `webhooks create`, and `webhooks rotate-secret`
print belong in a file or secret store, never in logs or tool output; revoke a key that was printed.

## Local development server

`samva dev` runs a local Samva API on `127.0.0.1` without an account. It never delivers email or
WhatsApp messages to recipients. Registered webhook URLs, including public URLs, receive message
text. Use it to write and test an integration. `samva dev --port 0 --json` prints one record whose
`data` holds `url`, `apiKey`, `hostedAddress`, and `whatsAppNumber`, and runs until it is stopped; set
the client's `baseUrl` and `apiKey` to those values. A `422` that says the local `samva dev` server
does not support an operation is about the server, not your request.
`POST /_samva/messages/<message-id>/reply` with `{"text":"..."}` answers a message as its recipient,
and `GET /_samva/snapshot` returns its newest messages, webhook deliveries, and refused operations.
A person can see the same messages, events and webhook attempts by opening `url` in a browser.

## Revision-fenced edits

Agent drafts and publication, template workspaces, and newsletter issues fence writes to the
revision you last read. A stale revision is refused (HTTP 409 for an agent draft); read again,
reapply your change, and retry with the new revision. Never retry with a guessed or newer revision
you did not read.

- Agents: `samva agents get <agent-id> --json | jq .data.draft > draft.json`, edit, then
  `samva agents draft replace <agent-id> --revision <revision> --file draft.json`. Replacement
  replaces the whole draft and returns the new revision.
- Template workspace: `samva templates workspace open` returns the revision every other
  `workspace` subcommand is fenced to; a workspace that moved refuses them, and reopening is the
  recovery. A source that does not build is a successful call carrying a null declaration and
  located findings. Every subcommand prints its complete result as JSON, the input to the next call.
- Newsletter issues: `samva newsletters issues` reads the revision with `list` or `open`, takes it
  with `--revision` for edits, and `save` returns the commit that
  `samva campaigns create --issue-path ... --issue-commit` sends. Editing a draft sends no email.

## Service announcements

For required account notices, check `samva campaigns list --revision <revision>` first. Add
`--namespace <ns>` for the target namespace with an organization credential. Page through all results and match both revision and namespace, including null. Create a draft with `samva campaigns create`, an explicit
`--from`, email content, `--service-revision` and `--recipients <file>`. Each JSON entry needs
a unique `reference` and an `email`. Optional `name` names a new contact. `externalId`, `profile` and
`metadata` require contact write access. Creation fixes the list, recipient details, content and
policy. Add `--pilot-size` at creation to pause for review if more people qualify.

Check `samva campaigns preview --campaign-id <id>` and `samva campaigns estimate <id>`.
`samva campaigns test --campaign-id <id>` sends a real email to the signed-in person.
Schedule only the reviewed ID with `samva campaigns runs create <id>`. Read the original campaign and runs after an uncertain result before retrying unchanged.
Never create another revision automatically after a conflict. It could send twice.

Read `samva campaigns runs get <id> <run>` and `samva campaigns runs recipients <id> <run> --all --jsonl`.
At `pilot_review`, recheck for late bounces and complaints. Only after approval, run
`samva campaigns runs resume <id> <run> --continue-pilot` to send the rest. Cancelling is final.
See the [service announcement guide](https://samva.dev/docs/channels/email/service-announcements).

## Mailboxes

Commands that take ids put the mailbox id first, as in
`endpoints update <mailbox-id> <endpoint-id>`. Run `samva org current --json` and find the
entry with `available: true` in `data.organization.hostedAddresses`. Pass its exact `address` to
`samva mailboxes create --address` for a shared mailbox. Wait for `sendingStatus` to be `ready`
before sending. For more addresses or a personal mailbox, verify a domain and enable receiving.

`read` and `reply` also accept Samva Mail
thread links; the link selects its organization for that command, and an API key follows only
links for its own organization.

Thread ids (`thread_...`) and message ids (`msg_...`) are different: `samva mailboxes threads`
returns thread ids, and `list-thread-messages <mailbox-id> <thread-id>` returns that thread's
message ids.

To find an email, receipt or invoice, search the mailboxes you can read: use
`samva mailboxes all-threads --query 'receipt'` across readable mailboxes, or
`samva mailboxes threads <mailbox-id> --query 'receipt'` for one mailbox. `samva messages list`
reads the organization message log, which excludes personal mailbox messages and most imported
history. An empty result does not rule out a match in a mailbox. For an empty log, `--json` and
`--all --jsonl` write one `organization_log_empty` warning to stderr unless `--status`,
`--direction outbound` or `--cursor` is set; stdout and the exit code do not change.

Approvals: read the held action with `actions get` or `needs-you`, review its decision, then
`actions approve` or `actions deny` with `--review-round` set to the round you observed. Never
default the round or substitute the latest value. A stale round returns `409`: refresh the action,
review the new decision, and decide again. The decider must be a person other than the proposer.
When a teammate has answered since the reply was proposed, approving returns `409` with code
`conversation_answered`. Read the conversation, then add `--acknowledge` with its newest message id.
`actions cancel` and `actions retry` need a person signed in with `samva login`; an API key gets
`403`, so an automation cannot cancel or retry its own send.

Confirming a send: poll `actions get <mailbox-id> <action-id> --json` until `state` is `completed`,
`notSent`, or `uncertain`, within the receipt's `executeUntil`. A `queued` action has no
`messageId`; an accepted one names it in `send.messageId` and its thread in `send.threadId`. A send
held by email onboarding review stays `queued`; `samva email doctor` and
`samva email review status` report the review.

Replies appear in Inbox and the conversation remains discoverable in Sent.
Find unread replies with `threads --folder inbox --unread`.

Free-form WhatsApp text outside the customer's 24-hour window fails with
`WhatsAppServiceWindowClosedError`; send an approved template instead.

## Policies

`samva policies set` replaces a scope's complete configuration and `clear` empties it; both read
the current version first unless `--if-version` pins the snapshot you already read. `get` reports
`version` (`0` when unset). Rules supply exactly one of `decide` (a default) or `atLeast` (a
binding floor). On `409`, reload and review before editing again; never automatically retry stale
configuration against a newer version.

## Deletion and sharing refusals

`samva templates delete` and `samva templates projects delete` are refused with
`TemplateInUseError` (`409`) while anything references the template, listing reference kinds and
ids; remove those references first. Sent-message history keeps its snapshots.

`samva templates projects archive <id> --expected-version <n>` closes a project to changes and keeps
it sending. Read `lifecycleVersion` with `projects get` and what it would meet with
`projects archive-preview`. Every change to an archived project, deletion included, is refused with
`project_archived` (`409`) until `projects restore`. `archive_deferred` names work to finish first;
never save, discard, or delete a share link to clear it without asking. When `retryAt` is set, repeat
the same command then.

`samva templates transfer preview <id> --to <project-id>` shows what moving one email to another
project would do; `transfer start` with its `--preview-token` moves it. The id, handle, versions and
sends stay the same. `transfer_blocked` lists work to finish first and `transfer_changed` asks for a
new preview. After a lost answer run `transfer get <id>` and the `resume` command it prints, never a
second `start`.

`samva email domains update <id> --shared false` is refused while a namespace uses one of the
domain's senders as its default; select another first with
`samva email senders set-default <id> --namespace <namespace-id>`.

## Template projects in Git

`samva templates init` and `samva templates clone` configure a repository-local credential helper
that exchanges Samva authorization for a short-lived, repository-scoped credential; the token never
enters the remote URL or Git config. Ordinary `git fetch`, `pull`, `commit`, and `push` synchronize.
A pushed commit reaches the next hosted workspace open; independent draft edits rebase, and
overlapping edits produce explicit conflicts.

Git runs the helper through the CLI binary that configured it, then `samva` from `PATH`, then
`bunx --bun --silent @samva/cli`, so it needs a CLI that is signed in or has `SAMVA_API_KEY`. A
failing helper prints one stderr line naming itself and the binary it ran before Git reports
`could not read Username ... Device not configured`.

Install from the project's lockfile (`bun install --frozen-lockfile`; `bun.lock` is its only
tracked lockfile) before `samva templates check` or `samva templates build`. Template commands run
the project's installed `@samva/markup` and `@samva/vite` under Node.js. Without Node.js they stop
and name the version they need, and a toolchain off the release line this CLI drives stops with the
`npm install` command that fixes it; other commands are self-contained.

`samva templates publish` publishes a clean, pushed commit: it checks that the commit is an ancestor
of the fetched `origin/<default-branch>` and creates an immutable receipt, and it never pushes or
rewrites history.

## Agent modules

`samva agents build`, `info`, and `publish --dir` evaluate the project's top-level declaration
locally — run them only on source you trust. Tools declare `replay` and may declare `approval`,
while Samva's stricter policy floors still apply.

## Packaging and brands

`@samva/cli` ships the JavaScript implementation and its runtime dependencies. Its launcher prefers
the matching platform `@samva/cli-*` executable and falls back to the packaged JavaScript CLI
through Bun when npm omits optional dependencies. Depend on `@samva/cli`, never a native artifact.

Brand resolution stays in the CLI, which passes `samvaBrandPlugin` to the project's authoring
toolchain, so standalone `@samva/vite` stays independent of Samva authentication and storage;
standalone callers supply their own resolver. The README owns resolution order and configuration.
`samva brands pull` writes `.samva/brands/<slug>.json`, the offline snapshot; keep `.samva`
gitignored.

Use `samva whatsapp accounts list` to inspect managed accounts and `samva whatsapp numbers list` for connected senders.
