import { isMailOrganizationSlug } from "@samva/core/mailboxes/link";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import { identity } from "effect/Function";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Organizations from "samva/effect/organizations";
import * as Whoami from "samva/effect/whoami";

import { writeFolderOrg } from "../config/folder-org";
import { readConfig, resolveExecutionContext, selectProfile, writeConfig } from "../config/store";
import { SAMVA_API_KEY } from "../env";
import { CliAuthError, CliUsageError, SamvaCliError, toCliApiError } from "../errors";
import { getClientProvider } from "../lib/client";
import { deriveOverride } from "../lib/derive/curated";
import { AGENT_AUTH_HINT } from "../lib/examples";
import { listOrganizations } from "../lib/oauth";
import { jsonFlag, printFields, printJson } from "../lib/output";
import { printResult } from "../lib/output";
import { orgAvatarCommand } from "./org-avatar";
import { orgInviteCommand } from "./org-invite";
import { usageCommand } from "./usage";

const hostedAddressStatus = (entry: { readonly available: boolean; readonly sendable: boolean }) =>
  entry.available
    ? "available for a new mailbox"
    : entry.sendable
      ? "ready to send"
      : "still being set up or paused";

const list = Command.make("list", { json: jsonFlag }).pipe(
  Command.withDescription(
    "List the organizations you can access (multi-org under OAuth; single org under API key)",
  ),
  Command.withExamples([
    {
      command: "samva org list",
      description: "List orgs (OAuth) or show API-key org",
    },
    { command: "samva org list --json", description: "Machine-readable org list" },
  ]),
  Command.withHandler(({ json }) =>
    Effect.gen(function* () {
      // Resolve the execution context once — reading the OS keyring spawns a
      // subprocess, so a single resolve serves the token, API URL, and marker.
      const context = yield* resolveExecutionContext;
      // Under OAuth login the token is user-scoped, so list every org the user
      // belongs to (no active org required). API keys are bound to one org.
      if (context.credentials) {
        const orgs = yield* listOrganizations(context.apiUrl, context.credentials.accessToken);
        if (json) return yield* printJson(orgs);
        if (orgs.length === 0) {
          return yield* Console.log("You are not a member of any organizations yet.");
        }
        const lines = orgs.map((org) => {
          // The marker reports the profile's configured org, so a one-shot
          // --org/SAMVA_ORG override never restars a different row.
          const marker = org.slug === context.profileOrgSlug ? "* " : "  ";
          return `${marker}${org.slug}  ${org.name}`;
        });
        yield* Console.log(lines.join("\n"));
        return yield* Effect.logInfo("\nSet the active organization with `samva org use <slug>`.");
      }

      const client = yield* getClientProvider;
      const data = yield* Organizations.get().pipe(
        client.provide,
        Effect.mapError((error) => toCliApiError("Could not load organization", error)),
      );
      if (json) return yield* printJson([data]);
      yield* printFields([
        ["Name", data.name],
        ["Slug", data.slug],
        ["ID", data.id],
        ["Plan", data.plan],
      ]);
      yield* Effect.logInfo(
        "\nNote: an API key is scoped to a single organization. Run `samva login` for multi-org access.",
      );
    }).pipe(json ? Effect.provideService(References.MinimumLogLevel, "None") : identity),
  ),
);

const use = Command.make("use", {
  slug: Argument.String("slug").pipe(Argument.optional),
  here: Flag.Boolean("here").pipe(
    Flag.withDescription("Pin the organization in this folder"),
    Flag.withDefault(false),
  ),
  clear: Flag.Boolean("clear").pipe(
    Flag.withDescription("Remove this folder's organization pin"),
    Flag.withDefault(false),
  ),
}).pipe(
  Command.withDescription(
    "Set the active organization for OAuth sessions (ignored when using SAMVA_API_KEY)",
  ),
  Command.withExamples([
    {
      command: "samva org use my-org-slug",
      description: "Set active org after samva login",
    },
    { command: "samva org use my-org-slug --here", description: "Pin an org for this folder" },
    { command: "samva org use --here --clear", description: "Clear this folder's pin" },
  ]),
  Command.withHandler(
    Effect.fnUntraced(function* ({ slug: inputSlug, here, clear }) {
      const slug = Option.getOrUndefined(inputSlug);
      if (clear) {
        if (!here || slug !== undefined)
          return yield* new CliUsageError({
            code: "invalid_org_clear",
            message: "Use `samva org use --here --clear` to remove the folder's pin.",
          });
        const path = yield* writeFolderOrg(undefined);
        return yield* printResult(
          { action: "org.use", source: "folder", path, cleared: true },
          `Cleared the folder organization pin at ${path}.`,
        );
      }
      if (slug === undefined)
        return yield* new CliUsageError({
          code: "missing_org_slug",
          message: "Provide an organization slug.",
        });
      if (SAMVA_API_KEY) {
        return yield* new CliAuthError({
          code: "api_key_org_override",
          message:
            "samva org use is unavailable with SAMVA_API_KEY; API keys are organization-scoped.",
        });
      }
      if (here) {
        if (!isMailOrganizationSlug(slug))
          return yield* new CliUsageError({
            code: "invalid_org_slug",
            message: "Provide a valid organization slug.",
          });
        const path = yield* writeFolderOrg(slug);
        return yield* printResult(
          { action: "org.use", source: "folder", slug, path },
          `Pinned "${slug}" at ${path}.`,
        );
      }
      const config = yield* readConfig;
      const profile = yield* selectProfile(config);
      const current = config.profiles[profile] ?? { credentialIdentity: "none" as const };
      yield* writeConfig({
        ...config,
        profiles: { ...config.profiles, [profile]: { ...current, orgSlug: slug } },
      });
      yield* printResult({ action: "org.use", slug }, `Active organization set to "${slug}".`);
    }),
  ),
);

const current = deriveOverride(
  "current",
  { json: jsonFlag },
  {
    prepare: () =>
      Effect.gen(function* () {
        const context = yield* resolveExecutionContext;
        if (!context.apiKey && !context.orgSlug) {
          return yield* new CliAuthError({
            code: "missing_organization",
            message: "No active organization set. Run `samva org use <slug>` or `samva org list`.",
          });
        }
        return context;
      }),
    context: (context) => context,
    call: () => Whoami.get(),
    failure: (error) => {
      const failure = toCliApiError("Could not look up the organization", error);
      return new SamvaCliError({
        message: `Could not look up the organization. ${failure.message}`,
        api: failure.api,
      });
    },
    render: ({ organization }, _input, context) =>
      printFields([
        ["Slug", organization.slug],
        ...(organization.hostedAddresses.length === 0
          ? [["Samva address", "none"] as const]
          : organization.hostedAddresses.map(
              (entry) =>
                ["Samva address", `${entry.address} (${hostedAddressStatus(entry)})`] as const,
            )),
        ["Organization source", context.orgSource],
      ]),
    mapOutput: ({ organization, credential }, _input, context) => ({
      activeOrgSlug: organization.slug,
      orgSource: context.orgSource,
      organization,
      credential:
        credential.type === "apiKey"
          ? { type: credential.type, id: credential.id, name: credential.name }
          : { type: credential.type, id: credential.user.id, name: credential.user.name },
    }),
  },
).pipe(
  Command.withDescription("Show the active organization and its Samva addresses"),
  Command.withExamples([
    { command: "samva org current", description: "Show the active org and its Samva addresses" },
    {
      command: "samva org current --json",
      description:
        'JSON data: { "activeOrgSlug": "...", "orgSource": "...", "organization": {...}, "credential": {...} }',
    },
  ]),
);

export const orgCommand = Command.make("org").pipe(
  Command.withDescription(`Manage organizations. ${AGENT_AUTH_HINT}`),
  Command.withExamples([
    { command: "samva org list", description: "List accessible organizations" },
    { command: "samva org use my-org-slug", description: "Set active org (OAuth)" },
  ]),
  Command.withSubcommands([list, use, current, orgInviteCommand, orgAvatarCommand, usageCommand]),
);
