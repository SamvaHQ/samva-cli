# @samva/cli

Use `samva` to send email and WhatsApp messages and manage domains, templates and mailboxes from your terminal. The npm package includes
the JavaScript implementation and selects a self-contained native executable when
one is available. Template authoring commands run the project's `@samva/vite`
toolchain under Node.js 22 or newer.

## Install

```sh
npm install -g @samva/cli
samva --help
```

In a project, install it locally with `npm install @samva/cli` and run it as `npx samva --help`, or
run it without installing as `npx @samva/cli --help`. A local install puts the binary in
`node_modules/.bin`, so use the `npx samva` form for every command in this guide.

The npm package prefers the matching macOS or Linux executable. If npm omits
optional dependencies, the same command falls back to the packaged JavaScript
implementation when Bun is installed. Native executables for each platform, with a `SHA256SUMS`
file, are also attached to the CLI's [GitHub releases](https://github.com/SamvaHQ/samva-cli/releases),
beside its source.

## First run

Examples use shell variables such as `$DOMAIN_ID`. Get each ID from the matching list or
create result in your organization. Sample IDs illustrate the format only.

Sign in, create a mailbox on your Samva address, send from it, and watch for the reply:

```sh
samva login
samva org use <slug>   # `samva org list` shows your organizations
samva org current      # Lists your Samva addresses; use the one marked available
# Example when the available address is acme@samva.email:
samva mailboxes create --address acme@samva.email --name Support
samva mailboxes send mbx_... --to ada@example.com --subject "Hello" --text "Hello from Samva."
samva mailboxes events mbx_...
```

`org current` prints labelled fields. To capture only the slug in a script, use
`org_slug=$(samva org current --json | jq -r .data.activeOrgSlug)`.

`create` prints the mailbox ID the other commands take. `mailboxes create` takes one of the exact Samva
addresses that `org current` lists, or a full address on a verified domain with receiving enabled. `events` prints each received, sent, and
held message as a JSON line until you press Ctrl+C. See the
[mailbox CLI guide](https://samva.dev/docs/mailboxes/cli?utm_source=readme&utm_medium=cli) for replies, approvals, and quarantine.

Read a conversation with `samva mailboxes read '<Samva Mail thread link>'` or
`samva mailboxes read mbx_... thread_...`. To read one message, pass its `msg_...` ID in place of the
thread ID. `read --web` opens the thread. Use `reply --draft` with a link or with mailbox and
message IDs to save an email reply for review. Use `send --draft` to save a new draft.
Replies appear in `inbox` and the thread stays discoverable in `sent`, so
`threads --folder inbox --unread` finds new replies. `--folder` takes `inbox`, `assigned`, `pending`, `sent`,
`archived`, `trash`, or `spam`.

A send returns an action receipt, not a delivery. A new organization's first sends can wait on email
onboarding review; the action stays `queued` until the review decides. `samva email doctor` and
`samva email review status` report the review state.

`samva mailboxes actions cancel` and `actions retry` need a permitted person signed in with
`samva login`. An API key is refused with `403`, so an automation cannot cancel or retry its own
send.

To confirm a send landed, keep the receipt's `actionId` and poll
`samva mailboxes actions get mbx_... mbxact_... --json` until `state` is `completed`, `notSent`, or
`uncertain`, no later than the receipt's `executeUntil`. A `queued` action has no `messageId` yet;
once it is accepted, `send.messageId` names the sent message and `send.threadId` its thread, so
`list-thread-messages` shows it there. Delivery to the recipient arrives later as
`mailbox.message.delivered`: use `samva mailboxes events` or a webhook for long waits.

## Develop against a local server

`samva dev` runs a Samva server on your machine, without an account. It never delivers email or
WhatsApp messages to recipients. It sends message text to the webhook URLs you register, which can be
on `http://localhost`. A public URL receives the text too.

```sh
samva dev                  # http://127.0.0.1:4747; prints the key and a client snippet
samva dev --port 0 --json  # A free port; one line whose data holds url, apiKey, hostedAddress, whatsAppNumber
```

Set your client's `baseUrl` and `apiKey` to the printed values. The server answers email and WhatsApp
sends, message status and content, mailboxes, contacts, and webhooks, with the same types and errors
as the hosted API. An operation it does not support fails with `422` and a message that names it.
Live keys (`samva_sk_live_...`) are refused. State is in memory, so each start is clean.

Open the address in a browser for the inbox. It shows each email and WhatsApp message as it arrives:
the rendered email, its headers and events, and every signed webhook attempt with your handler's
answer. You can deliver a reply, mark an email bounced or complained, receive a WhatsApp message, or
reset the server. Remote images load, and links open in a new tab.

Tests can play the other side over HTTP under `/_samva`: answer a message, deliver a new email or
WhatsApp message, report a bounce or a complaint, or close the WhatsApp customer service window.

```sh
curl -X POST http://127.0.0.1:4747/_samva/messages/msg_.../reply \
  -H "content-type: application/json" -d '{"text":"Yes, please."}'
```

## Shell completions

Generate a completion script from the installed CLI. Regenerate it after upgrading the CLI.

```sh
# Bash
samva --completions bash >> ~/.bashrc

# Zsh
mkdir -p ~/.zsh/completions
samva --completions zsh > ~/.zsh/completions/_samva
# Add ~/.zsh/completions to fpath, then run `autoload -Uz compinit && compinit` in .zshrc.

# Fish
mkdir -p ~/.config/fish/completions
samva --completions fish > ~/.config/fish/completions/samva.fish

# sh is an alias for the Bash-compatible script
samva --completions sh
```

## Authentication and execution context

For agents and CI, set an organization-scoped API key:

```sh
export SAMVA_API_KEY="samva_sk_live_..."
```

For interactive use, sign in with OAuth and choose an organization:

```sh
samva login
samva org list
samva org use <slug>
```

`SAMVA_API_KEY` takes precedence over a stored OAuth credential. An API key is already scoped to
one organization, so `--org` and `SAMVA_ORG` are rejected when it is set. With OAuth, organization
selection resolves as `--org`, then `SAMVA_ORG`, then the nearest `.samva/org` folder pin, then
the selected profile's organization. Mail links select their own organization for that command.
Use `samva org use <slug> --here` to pin a folder and `samva org use --here --clear` to clear its
pin. `samva org current` and `samva profile show` show which layer selected the organization.

`samva login` is interactive. In a non-TTY, use `SAMVA_API_KEY` for automation or explicitly choose
the device flow with `samva login --no-browser`; `--no-input`, `--json`, and `--jsonl` reject login.
If a stored OAuth record is malformed, run `samva logout` and then `samva login`; API-key calls do
not read or decode stored OAuth credentials.

Profiles hold non-secret organization settings. Credentials stay in the OS keyring.

```sh
samva profile create acme --org acme
samva profile use acme
samva --profile acme email doctor
```

The profile resolves as `--profile`, then `SAMVA_PROFILE`, then the active profile, then `default`.
The API URL resolves as `--api-url`, then `SAMVA_API_URL`, then `https://api.samva.dev`. Profiles
do not select an API; a config whose profile sets `target` fails to load and names these overrides.

## Namespaces

Use `--namespace <id>` to filter `mailboxes list`, `webhooks list`, `agents list`,
`api-keys list`, `topics list`, `newsletters list`, `scheduled-messages list`,
`conversations list`, `knowledge list`, and `suppressions list`. `analytics stats` and `analytics delivery-metrics`
take the same filter. A filter narrows what the credential can already read.
Topics, newsletters, scheduled messages, and conversations also take `--namespace` when
creating a resource; topic subscription checks use it when resolving an address.

`samva namespaces assign <namespace-id>` moves exactly one resource into a
namespace, and `unassign` returns it to organization level. Select it with
`--domain`, `--sender`, `--contact`, `--template`, or `--whatsapp-number`. Use
`--phone-number` for a number in inventory, or `--sms-number` for an SMS routing number.
Both commands support `--dry-run`.

A scheduled message keeps its namespace when it sends later, including retries and resumes.
Analytics and conversations remain confined to a namespace key's own namespace.

Author a hosted agent with `samva agents init ./support --name "Support"`, then run `bun install`
in that directory. The scaffold imports its instructions, Markdown skills, and tools explicitly
from `agent.ts`; registering imports in `defineAgent` determines what the agent exposes.
`samva agents build ./support` validates the declaration and writes one ES module to
`dist/agent.js`. `samva agents info ./support --json` reports the manifest and coded diagnostics;
invalid projects exit nonzero. `--entry <path>` selects another explicit entry. These commands
evaluate the project's top-level declaration locally, without calling its tool or event handlers.
Run the scaffold's `eval` package script from that directory to exercise its tool and event handler.

Create the hosted record with `samva agents create "Support"`, then publish the module with
`samva agents publish <agent-id> --dir ./support --revision <observed-revision>`. Omitting
`--revision` reads the current revision before publication; stale revisions fail without retry.
`--dry-run` validates the local module without making an API request. Without `--dir`, publish
uses the hosted draft. Each tool declares whether replay is `safe` or `unsafe`; its optional
approval requirement combines with Samva's policy floors, with the stricter requirement winning.

Use `knowledge add-website --url <https-url>` or `knowledge add-file --media-id <ready-upload-id>`
with `--namespace` to add a source for agents in that namespace. Sources can be attached to several
agents in the same namespace and cannot be shared across namespaces. `knowledge get <id>` reads
one source and `knowledge sync <id>` refreshes it. Organization brands remain readable by namespace
keys for rendering; those keys cannot change them.

`samva suppressions list` reads one page, with optional `--type`, `--status`, and `--search`
filters; `--all --jsonl` streams every page. An organization key lists every scope without a
namespace filter, and `--namespace` selects exactly that namespace. A namespace key reads and
removes only its own entries. Entries include `namespaceId`; `null` means a suppression that
protects every namespace. Review the reason before `samva suppressions remove <id> --yes`.
`--dry-run` previews removal without a request. Other applicable suppressions still prevent delivery.

## Common operations

```sh
# Send an inline email. --to is repeatable. --from is any address on a verified domain.
samva email send --from hello@yourdomain.com --to ada@example.com --subject "Hello" --text "Hi!"

# Pipe the plain-text body from stdin.
printf 'Hi from a pipeline' | samva email send \
  --from hello@yourdomain.com --to ada@example.com --subject "Hello" --text -

# Pipe a rendered HTML body from stdin.
render-email | samva email send \
  --from hello@yourdomain.com --to ada@example.com --subject "Hello" --html -

# Render a published template.
samva email send --from hello@yourdomain.com --to ada@example.com --template-slug welcome-email \
  --template-data '{"name":"Ada"}'

# Wait for delivery or a terminal delivery outcome.
samva email send --from hello@yourdomain.com --to ada@example.com --subject "Hello" --text "Hi!" \
  --wait --timeout 2m

# Find email and receipts across readable mailboxes.
samva mailboxes all-threads --query 'receipt'

# Inspect a message and its events.
samva messages get <message-id>
samva messages events <message-id> --json

# Inspect configuration and remote email state without mutating it.
samva email doctor --json

# Read and set organization open/click tracking defaults.
samva email tracking defaults get
samva email tracking defaults set --opens on --clicks off

```

`--from` takes a bare address (`--from-name` adds a display name). Omit it only when the template
sets `fromDefault`, the organization has a default sender (`samva email senders set-default`), or
it has exactly one verified sender. A new organization whose only sending identity is a hosted
mailbox address has none of these, so the send fails with `FromAddressRequiredError` (`422`) and
its `verifiedDomains` and `addresses`; pass `--from` with the first address its next step names, or any address on one of those domains.

## DKIM rotation

Stage a new selector with an explicit retry key:

```sh
samva email domains rotate-dkim "$DOMAIN_ID" --idempotency-key rotation-2026-09 --dry-run
samva email domains rotate-dkim "$DOMAIN_ID" --idempotency-key rotation-2026-09 --json
```

Reuse the same key for retries. Publish the returned `record`, then run
`samva email domains check "$DOMAIN_ID"` to advance verification and cut over.
Keep `formerRecord` published. `minimumRetainUntil` is only a minimum retention horizon;
retirement requires separate approval and verification that at least two actual former-record
TTLs have elapsed. The command never removes DNS records.

## Template projects

`samva templates suggest "<brief>"` lists the gallery designs that fit a brief, and `samva templates
from-brief "<brief>"` creates a project from the best match (or `--gallery-template <id>`) and
prints the dashboard editor link, which opens the assistant with the brief ready to send.

Create a starter-backed project, or clone an existing template project. Samva creates the project
identity and Artifact repository; Git owns the local checkout and synchronization:

```sh
samva templates init --name "Welcome email" --dir welcome-email
# samva templates clone "$PROJECT_ID" --dir welcome-email
cd welcome-email
bun install --frozen-lockfile
bun run dev
```

The starter repository contains `@samva/markup`, `@samva/vite`, Vite, the project theme, and its
lockfile. The CLI deliberately loads `@samva/vite` from the current project, so local preview,
check, render, and build use the compiler version recorded in that lockfile. A project without
`@samva/markup`, `@samva/vite`, and `vite` fails with the install command
(`npm install --save-dev @samva/markup@~0.27.0 @samva/vite@~0.27.0 vite@8`). The clone has a normal HTTPS
`origin`; its repository-local credential helper obtains a one-hour, repository-scoped Artifact
credential from Samva when Git needs one. The credential is not written to the remote URL or Git
configuration.

`init` and `clone` do not install dependencies; run `npm install` or `bun install` in the project
before `templates check`, `render`, or `dev`.

```sh
samva templates dev
samva templates check
samva templates check --json
samva templates render templates/welcome/email.html --fixture standard
samva templates snapshot templates/welcome/email.html --fixture standard
samva templates build --out dist/templates.json
samva templates check --watch
samva templates check --watch --jsonl
git add templates components theme.css
git commit -m "feat: update welcome email"
git push origin main
samva templates publish --commit HEAD --json
```

A project holds as many messages as you need, sharing its components, theme, and lockfile. Write
another entry, register it, then publish every entry at one commit:

```sh
samva templates add templates/reset/email.html
git add templates && git commit -m "feat: add password reset" && git push origin main
samva templates publish --all
```

`add` uses the entry's local id as the template's handle (`reset-email` here, or what `sml.json`
pins); pass `--slug` and `--name` to choose others. Samva registers email and WhatsApp entries, one
language at a time. `publish --all` publishes every template in the project, reports each result,
exits non-zero when any entry failed, and lists committed `email.html` and `whatsapp.html` files
that are not registered. Rerunning it after a partial failure is safe. After `git mv`,
`samva templates move <old-path> <new-path>` points the template at the new file and keeps its id,
handle, and publications.

A message is a directory under `templates/` (`emails/` is also recognized) holding `email.html`,
`whatsapp.html`, or `sms.txt`, with its example inputs in `examples/*.json`; `email.hi.html` is the
Hindi version of an email. Every authoring command scans whichever folders exist, and `--dir <dir>`
scans only that one. An entry's id is its directory and channel (`templates/shipped/email.html` is
`shipped-email`), and `sml.json` can pin another. The compiler reads the files and runs nothing.
`check` compiles every message and renders every example; `build` writes those rendered examples,
each template's input schema, and its compiled template.

A project with TSX templates fails `check`, `build`, `export`, and `publish`, which name each file
and how to convert it. `render`, `snapshot`, and `dev` still show the messages already written in
HTML and text. Convert the file, then `samva templates move templates/shipped.tsx
templates/shipped/email.html` keeps the template's id, handle, and publications. See the
[upgrade guide](https://samva.dev/docs/sml/authoring-tsx?utm_source=readme&utm_medium=cli).

The JSON file written by `build` uses `schemaVersion: 5`. Its `result` is the `@samva/vite/build`
result: `files[]`, one per entry, each with `id` (the path), `templateId`, `ok`, `diagnostics`, and a
`template` carrying `channels`, `source`, `inputSchema`, `compiled`, `fixtures[]` (each with its
`email` subject, preheader, HTML and text, its `sms` text, or its `whatsapp` message), and
`compatibility` findings. The CLI's stdout envelope remains version 1.

For imported email assets, pass their actual serving base to `check` or `build`, for example
`samva templates build --out dist/templates.json --asset-base https://cdn.example.com/email`.
These commands require an HTTPS base for delivery; they do not invent a URL or upload assets.
`templates export --out dist/email` remains the way to write a local HTML/text export
with relative asset URLs, plus `<fixture>.sms.txt` and `<fixture>.whatsapp.json` for those channels.
Like `check` and `build`, it treats the current directory as the project: its `theme.css` themes
the export and `samva:brand` resolves live or from `.samva/brands`.

`git fetch`, `git pull`, `git add`, `git commit`, and `git push` are ordinary Git operations.
The next hosted workspace open picks up a pushed commit, rebases independent draft edits, and
records explicit conflicts for overlapping edits.

The CLI's `init` and `clone` commands configure the repository-local helper; `publish` does not push
for you. It accepts a clean commit that is reachable from the fetched `origin/<default-branch>`
and publishes that exact commit. A clone records its project in `samva.projectId`; pass
`--project-id` from a checkout that `samva templates init` or `clone` did not create.

The helper is invoked by Git using its credential protocol. It accepts only an HTTPS host and path
matching the project's repository, then exchanges the current Samva credential for a read or write
Artifact credential. `samva templates credential` is an internal helper command, not a general
credential store. Local OAuth credentials remain in the OS keyring; `SAMVA_API_KEY` remains the
automation path.

Git runs the helper as the CLI that wrote it, then as `samva` from `PATH` if that file has moved,
then as `bunx --bun --silent @samva/cli`. The CLI that runs must be signed in (`samva login` or
`SAMVA_API_KEY` in the environment). When it fails, the helper prints one line to stderr naming
itself, the binary it ran, and the fix, before Git reports `could not read Username ... Device not
configured` on `git push`, `git pull`, or `git fetch`.

`samva templates dev [--dir <dir>] [--port <n>] [--host <name>] [--open]` starts the local visual
editor from the project's `@samva/vite/dev` under Node.js, with no `vite.config.ts`. It prints the
editor URL and runs until interrupted; `SIGINT` and `SIGTERM` close the server.

The CLI supplies Samva brand resolution to `dev`, `check`, `build`, `render`, `snapshot` and
`export`. An imported `samva:brand` uses `SAMVA_API_KEY` from the environment or project `.env`
(and `SAMVA_API_URL` for another endpoint), or `samva brands get --json` on `PATH` with your login
session. Live answers refresh `.samva/brands/<slug>.json`; an unavailable live brand falls back to
that snapshot with `brand-offline`. A changed live digest reports `brand-snapshot-stale`. With
neither a live answer nor a snapshot, the command fails with `brand-unavailable`. Keep `.samva/`
gitignored. Standalone `@samva/vite` callers configure a resolver themselves.

`samva templates check` uses the project's `@samva/vite/build` to compile every message, render
every example, and report located findings plus email-client compatibility findings. It writes no
files and exits non-zero on compile, example, or breaking compatibility errors. `--watch` reuses one
compiler session across template, component, and theme changes. Human mode prints each observation; machine watch mode
requires `--jsonl`. `--json` remains a bounded one-shot result. `SIGINT` and `SIGTERM` close the
watcher and keep the CLI's documented interrupt exit codes.

Every finding in `check --json` (`problems[]`), `build --json`, `render --json`, and `export --json`
has the same fields: `code`, `severity`, `message`, `file`, `line` and `column` when located,
`range` (the located extent), `fix` (what to write instead) when the compiler has one, and `edit`
(a machine-applicable change) when it offers one; `check` and `build` add `phase`, and a finding
tied to one fixture names it in `fixture`. Human output prints
`file:line:column severity code: message` and the fix beneath it, and prints an upgrade recipe shared by several files once. `check --json` also carries
`warnings[]` for compile warnings and `compatibility` for client findings.

`samva templates render <template> --fixture <name>` renders one example of a local template
through the project's `@samva/vite/render`. `<template>` is a local id or an entry path.
`--channel email|sms|whatsapp` picks the body (default: the entry's channel), `--locale` and `--time-zone`
set formatter locale and IANA zone. Use `--asset-base` for imported email assets. Use `--offline` to
read a cached brand. `--dir` narrows discovery. The default output is the subject, preheader, and plain-text body;
`--format html` prints the HTML and `--format json` (or `--json`) prints
`{ action: "templates.render", ok, template, fixture, subject, preheader?, html, text, diagnostics }`
(an SMS render carries `channel` and `text`; a WhatsApp render carries `channel` and `message`).
`--out <file>` writes the selected format to a file. A template or fixture that does not exist, or
a template that does not compile, exits `1` with located findings; an unknown name lists the valid
ones.

`samva templates snapshot <template> --fixture <name>` renders the email and screenshots it in a
headless browser at `desktop` (1280px) and `mobile` (390px) widths, in `light` and `dark` color
schemes, as full-page PNGs at `<out>/<template>-<fixture>-<viewport>-<scheme>.png` (default
`--out .samva/snapshots`). `--viewport desktop,mobile` and `--scheme light,dark` narrow the set.
`--json` prints `{ action: "templates.snapshot", ok, template, fixture, browser, out, files: [{ viewport,
scheme, width, path }] }`. The browser is the `playwright` (or `playwright-core`) your project
installs; without it, a system Google Chrome or Chromium, found in the usual locations or at
`SAMVA_CHROME`. With neither the command fails and names both remedies. Screenshots emulate the
color scheme; they do not reproduce a particular mail client's rendering.

`samva templates build` runs the same compiler gate and writes the complete compiled result as a
versioned JSON artifact for package and deployment pipelines. Its terminal/JSON result stays
bounded and reports only the destination, compiler version, and file count.

`samva templates publish` resolves the requested revision to an exact commit, verifies the working
tree is clean and the commit is an ancestor of the fetched `origin` default branch, then creates an
immutable publication receipt for each selected entry: the named entry, every entry with
`--all`, or the project's only entry. It does not rewrite Git history or alter the working tree.

`templates list`, `get`, `create`, `update`, and `delete` operate on template metadata. They do not
replace the project repository, workspace, or native Git history. `delete` permanently removes the
template and its publications; sent-message history keeps its snapshots and the project file remains.
`templates projects delete` removes a project with every template in it, its repository and its
workspace.

Inline email requires `--subject` and exactly one body source: `--html` or `--text`. Pass `-` as
the value to read that body from stdin: `--text -` reads a plain-text body and `--html -` reads an
HTML body. Only one body may come from stdin, so passing both `--text -` and `--html -` is rejected.
Template sends use exactly one of `--template-id` or `--template-slug`, with optional
`--template-data`, and omit `--subject`.

`--wait` polls until the message is delivered or read, or reaches a terminal failure. It defaults
to a two-minute timeout. `--timeout` is valid only with `--wait`, and `--wait` cannot combine with
`--dry-run`, since a dry run makes no API call and has nothing to wait on. A timeout or terminal
delivery failure returns non-zero after printing the last message state.

## Brands

A template reaches its organization's brand with `@import "samva:brand";` (the default brand) or
`"samva:brand/<slug>"` in `theme.css`. The brand lives in Samva, not in the project, and these
commands work with it:

```sh
samva brands list
samva brands get acme --json
samva brands pull              # the default brand
samva brands pull acme
samva brands push brand.css --brand acme --dry-run
samva brands push brand.css    # updates the default brand
samva brands push brand.css --name "Acme"   # also renames it
```

`samva brands pull [slug]` writes `.samva/brands/<slug>.json` in the project (`--project <dir>`,
default the current directory). `@samva/vite` resolves `samva:brand` from that snapshot when it
cannot reach the live brand, so builds and previews work offline. Pull never touches `theme.css`;
keep `.samva` in `.gitignore`, because the API owns the brand.

`samva brands push <file>` validates the file against the brand CSS grammar before uploading:
`@theme` variables, one dark-mode `@theme` of colors, and `@font-face` rules with https WOFF2
sources. CSS outside it exits `1` with every finding located at `file:line:column`, and nothing is
uploaded. `--brand <slug>` names the brand to replace; without it, push updates the organization's
default brand. `--name <name>` also sets the brand's display name in the same update. `--dry-run` validates without credentials or an API call. Published templates keep
the brand they were built against until they are republished.

## Scheduling and campaigns

[Choose or create a topic](https://samva.dev/docs/channels/email/topics?utm_source=readme&utm_medium=cli) and check consent before creating
a newsletter. Set `TOPIC_ID` to the ID from `samva topics list`. Tags narrow that audience.
Choose a future instant once and save it with a unique key for each intended send or run.

```sh
export SCHEDULED_FOR=$(node -p 'new Date(Date.now() + 86400000).toISOString()')
echo "$SCHEDULED_FOR"
```

```sh
samva scheduled-messages create --to ada@example.com --template-slug welcome-email \
  --template-data '{"name":"Ada"}' --at "$SCHEDULED_FOR" \
  --timezone America/New_York --idempotency-key welcome-ada
samva scheduled-messages list --status pending
samva scheduled-messages get <scheduled-message-id>
samva scheduled-messages cancel <scheduled-message-id> --yes

samva campaigns create --topic-id "$TOPIC_ID" --name "August launch" --template-slug august-launch \
  --include-tags newsletter
```

Save the campaign ID as `CAMPAIGN_ID`. Review the draft and audience before scheduling.
After a timeout, check `samva campaigns runs list "$CAMPAIGN_ID"` before retrying with
the same key and time. Never repeat creation to recover a run.

```sh
samva campaigns runs create "$CAMPAIGN_ID" --at "$SCHEDULED_FOR" \
  --idempotency-key august-launch
# Set RUN_ID from the returned run before reading its recipients.
samva campaigns runs recipients "$CAMPAIGN_ID" "$RUN_ID" --status failed
```

`--at` is an absolute ISO 8601 instant. `--timezone` is display and audit metadata for a
scheduled message; it never changes `--at`. `--from` names the sender, a verified sender or an address
on a verified domain; omitted, the schedule uses the default sender, else the only verified sender. Topic campaigns freeze when you schedule their first run.
Cancelling a scheduled message or campaign run requires confirmation. Dispatch already in progress
may still finish.

### Service announcements

For a required account notice, [check the revision and preview the draft](https://samva.dev/docs/channels/email/service-announcements?utm_source=readme&utm_medium=cli)
before creating it. Each entry in `accounts.json` needs a unique `reference` and an `email`.
Optional `name` names a new contact. To fill blanks with `externalId`, `profile` or `metadata`,
grant contact write access. Use an organization key. A restricted key needs `messages=write` and `announcements=write`.
Estimates need at least `contacts=read`. A namespace is a target filter. Read all pages with
`samva campaigns list --revision maintenance-2027-03 --all --jsonl` and match the exact revision
and namespace, including null for the organization.

This creates a draft and sends nothing. The list, sender, content and pilot size are fixed.

```sh
samva campaigns create --name "March maintenance" --service-revision maintenance-2027-03 \
  --from accounts@example.com --from-name Accounts --recipients accounts.json --pilot-size 25 \
  --subject "March 8 maintenance" --html "<p>Sign-in will be unavailable March 8 from 02:00 to 03:00 UTC.</p>"
```

Use the returned ID for `samva campaigns preview --campaign-id <id>` and
`samva campaigns estimate <id>`. To email yourself a real test, run
`samva campaigns test --campaign-id <id>`. After review, `samva campaigns runs create <id>`
starts sending. Check `samva campaigns runs get <id> <run>` and
`samva campaigns runs recipients <id> <run> --all --jsonl`. If the run pauses for
`pilot_review`, recheck delivery before using `samva campaigns runs resume <id> <run> --continue-pilot`
to send the rest. Cancelling ends that revision for good.

## Contacts

```sh
samva contacts list --search ada --limit 25
samva contacts list --fields plan,score --json
samva contacts list --custom-field plan --custom-field-value '"pro"' --json
samva contacts list --all --jsonl
samva contacts get contact_7q2xk9mvt4znw8rh --json
```

`list` returns a bounded page with a `nextCursor`; pass it as `--cursor` to resume. `--fields`
selects the custom-field keys included in each summary. Exact custom-field filtering requires
both `--custom-field` and `--custom-field-value`, with the value encoded as a JSON scalar
(for example `'"pro"'`, `42`, `true`, or `null`). `--search`, `--status`, `--after`, and `--before`
combine with that filter. `get` returns the contact's identities, profile, custom fields, and metadata.
If a list page fails, machine-readable stderr includes `details.cursor`. Retry with that
`--cursor` and the same filters to resume after the contacts already printed; a null cursor means
the first page failed, so retry without `--cursor`.

## Automation contract

Use `--dry-run` on supported mutations to validate input and preview the intended request. `email
send --dry-run` does not use credentials or call the API. Other previews may read state when needed
to show the resulting change. Destructive operations prompt in a TTY; automation must use `--yes`,
or it fails without changing state. `--no-input` prevents prompts and browser launches.

```sh
# Review a request without authentication or an API call.
samva email send --to ada@example.com --subject "Hello" --text "Hi!" --dry-run --json

# Traverse every page as one JSON record per line.
samva messages list --all --jsonl

# Suppress successful human output.
samva --quiet profile use acme
```

`--json` writes one bounded, versioned result envelope to stdout:
`{schemaVersion:1,type:"result",command,data}`. For resource lists, `--jsonl` writes one flat,
independently parseable outer result envelope per resource. Errors use the corresponding
`{schemaVersion:1,type:"error",command,reason,message,status?,details?,next?}` envelope on stderr and exit
non-zero. API errors use their `_tag` as `reason`, their HTTP status as `status`, and their
public fields as `details`. Fix `details.fields` and follow `next` before retrying. API 401 and 403
exit with code `4`. Human mode prints the same message and a `Try:` line. `--json`, `--jsonl`, and `--quiet` are mutually exclusive; assignment forms such as
`--json=true` are usage errors. `--quiet` suppresses successful output only. In machine modes,
stdout contains only result data; warnings and errors go to stderr.

Lists are paginated by default. Use `--limit` for a bounded page and `--cursor` with the printed `nextCursor` for the next one. `--all` requires
`--jsonl`, so an automated traversal stays streamable rather than producing an unbounded JSON
document. `--all` changes traversal only: bounded and unbounded JSONL records have the same outer
envelope, with the resource itself in `data`. Empty lists emit no records.

Exit codes are stable for automation:

|  Code | Meaning                                                                  |
| ----: | ------------------------------------------------------------------------ |
|   `0` | Success                                                                  |
|   `1` | API, operational, or terminal delivery failure                           |
|   `2` | Command syntax, validation, configuration, or confirmation failure       |
|   `4` | Authentication or organization-context failure, incl. an expired session |
| `124` | Wait or credential timeout                                               |
| `130` | Interrupted with `SIGINT`                                                |
| `143` | Terminated with `SIGTERM`                                                |

When `--json` or `--jsonl` is set, failures are emitted as JSON diagnostics on stderr, while stdout
remains a clean data stream. Lifecycle timeout, terminal delivery failure, and a later observation
failure are the intentional exception: they first preserve the last authoritative Message in a
result envelope with `partial:true` on stdout.

`samva webhooks test` is another result-bearing failure: an endpoint timeout, transport failure, or
non-2xx response preserves the complete test result on stdout, emits a typed diagnostic on stderr,
and exits `1`. Unlike lifecycle polling, that result is complete and does not set `partial:true`.

## Help and command map

```sh
samva --help
samva help --json
samva email send --help
```

Run `samva --help` for the full command list. `samva dev` runs a local server. The command families cover sign-in and
organizations (`login`, `logout`, `org`, `profile`), sending and receiving (`email`, `messages`,
`whatsapp`, `mailboxes`, `agents`, `scheduled-messages`), audiences and campaigns (`contacts`,
`campaigns`, `journeys`, `newsletters`, `topics`, `subscriptions`, `suppressions`), content
(`templates`, `brands`, `knowledge`), and account administration (`webhooks`, `api-keys`,
`namespaces`, `policies`, `analytics`, `conversations`, `events`, `feedback`). Each public API
operation without a hand-written command runs as a derived one, named from its group and
operation. Use `samva <command> --help` for flags and runnable examples.

Test a configured webhook against its real endpoint with an optional JSON payload. `--data` accepts
inline JSON or `@file`; omit it for Samva's default test event. `--dry-run` validates and previews
the request without credentials, an API call, or an endpoint delivery.

```sh
samva webhooks test "$ENDPOINT_ID" --dry-run
samva webhooks test "$ENDPOINT_ID" --data '{"event":"webhook.test"}' --json
samva webhooks test "$ENDPOINT_ID" --data @payload.json --json
```

`samva email doctor` reports resolved profile, API URL, auth source, organization access, the send
review decision, whether a Samva address can send, sendable domain and verified sender counts,
and domain-verification readback. `readyToSend` is true when a production send would be admitted and
a Samva address, a domain or a sender can carry it. It is read-only and does not inspect receiving configuration, check DNS itself, send an
email, or replay fixtures.
Each check is `passed`, `failed`, or
`unavailable`. A `failed` check carries the underlying error detail; `unavailable`, such as no
sending domain yet or a review in progress, is informational; a rejected review fails. The command always prints the full report, then
exits `1` if any check failed and `0` otherwise. The `--json` result's `data` adds an aggregate
`ok` boolean, and human output marks checks with `✓`, `!`, and `✗` respectively.

Use `samva email receiving status <domain-id>` to read a domain's receiving prerequisites in
order: sending verified, receiving enabled, and the inbound MX, which it looks up
live and names when mail is routed elsewhere.
`samva email receiving enable <domain-id> --catch-all [--endpoint <webhook-id>]`
accepts every address on a verified domain. Mail without a webhook, forwarding rule, or active
mailbox goes to the domain's chosen unknown-address mailbox, or is dropped by default. Pass
`--address` for exact recipients instead. `--catch-all` without `--address` keeps the exact addresses
already saved. The command acts by default; its `--dry-run` is offline
and does not require credentials or call the API.

`samva email receiving update <domain-id>` changes catch-all destinations in one request.
Use `--endpoint <webhook-id>` or `--clear-endpoint` for the webhook, and
`--unknown-recipient-mailbox <mailbox-id>` or `--clear-unknown-recipient-mailbox` for unknown
addresses. Omitted destinations stay unchanged. Clearing the webhook restores forwarding-rule and
mailbox routing; the unknown-address mailbox applies only without a webhook. Combine flags to
switch both destinations atomically. `--dry-run --json` previews the request offline.

A command that needs a subcommand, such as a bare `samva` or a group like `samva email`, prints its
help to stdout and exits `2`, so a script never mistakes a missing subcommand for success.

### Topics and subscription preferences

Create a topic with `samva topics create --name Newsletter --default opt_in`.
Use its id in `samva campaigns create --topic-id <id> ...`, or select it for a direct
email with `samva email send --topic-id <id> ...`.

`samva topics subscriptions check --email ada@example.com --channel email --json`
returns effective preferences, including topic defaults. Explicit status is written with
`samva topics subscriptions set <id> --email ada@example.com --channel email --status subscribed
--source import --json`. Both subscribed and unsubscribed are durable statuses.
For recipient-confirmed consent, use `samva subscriptions subscribe --topic-id <id>
--email ada@example.com --from news@example.com --json`; acceptance waits for recipient confirmation.

`samva newsletters list|get|create|update|delete` manages newsletters. `create --name Weekly`
creates a newsletter and its opt-in topic; `create --topic-id <topic-id>` adopts an existing topic.
Use `--archive enabled|disabled` and `--publication-slug <slug>` for publishing settings, and
`samva newsletters domains add|get|remove <newsletter-id> <hostname>` for custom archive hosts.
Subscriptions and sending defaults stay under `samva topics` with the returned `topicId`.

`samva newsletters issues <list|open|read|create|update|delete|save|check|render|head|history>`
authors newsletter-owned Markdown issues through the hosted workspace. Results are complete JSON
receipts in human mode and versioned envelopes with `--json`. Start with `list <newsletter-id>` or
`head <newsletter-id>` to read the revision; `open` returns the existing workspace without creating a
repository. `read`, `update`, `delete`, `check`, and `render` require `--path issues/<name>.md`
and `--revision`. `create` and `update` read Markdown from `--file <file>` or `--file -` for piped
stdin. Omit `create --revision` only when creating the first issue or retrying that request.
All writes require `--idempotency-key`; keep the key and payload identical across retries.
`save` additionally requires `--head <commit>` and `--message <text>` and returns the commit an
issue send pins. Create or replace campaign content with
`samva campaigns create --name October --topic-id <topic-id> --issue-path issues/october.md
--issue-commit <commit>` or `samva campaigns update <campaign-id> --issue-path issues/october.md
--issue-commit <commit>`. Both pin `{issue: {path, commit}, email: {}}` in the email campaign.
`campaigns preview` and `campaigns test` take the same content flags and required `--topic-id`;
the test sends only to the authenticated account email, with optional `--contact-id` for
personalization. `--template-data` supplies recipient fallbacks. An issue supplies subject,
preheader and body, so inline content and template references cannot accompany its pin.

After creating the campaign, save its ID as `CAMPAIGN_ID`. Review the pinned issue and
audience. Choose a future ISO 8601 time for `SCHEDULED_FOR` and a unique `RUN_KEY` for this
run. Scheduling uses the saved campaign definition and accepts no content override.

```sh
samva campaigns runs create "$CAMPAIGN_ID" --at "$SCHEDULED_FOR" --idempotency-key "$RUN_KEY"
```

If the request times out, check `samva campaigns runs list "$CAMPAIGN_ID"` before retrying.
Reuse the same key and time for a retry of that run.

`render` takes `--fixture <name> --target email|web`. `history --limit 20`
returns a bounded set of commits. Writes support `--dry-run`; `delete` requires `--yes` outside
a terminal. The API enforces namespace grants for issue workspace and send operations.

Topic mutations accept `--dry-run`. Removal uses `topics remove <id> --yes` outside a terminal.
`topics subscriptions list <id> --limit 20 --json` reads one page; `--all --jsonl` streams every page.
