import {
  SERVICE_AUDIENCE_MAX_RECIPIENTS,
  ServiceAudience,
} from "@samva/core/campaigns/service-audience";
import { IssuePin } from "@samva/core/contacts/issues";
import { contactReferenceLabel } from "@samva/core/contacts/summary";
import { NamespaceId } from "@samva/core/shared/base";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import type { JsonValue } from "samva/effect";
import * as Campaigns from "samva/effect/campaigns";

import { CliUsageError, SamvaCliError } from "../errors";
import { yesFlag } from "../lib/confirm";
import { deriveOverride } from "../lib/derive/curated";
import { namespaceField, namespaceFlag } from "../lib/namespace";
import { jsonFlag, printFields, truncateForDisplay, withoutSeries } from "../lib/output";
import { campaignPacingFields } from "../lib/run-hold";
import { fromFlag, fromNameFlag } from "../lib/sender-flags";
import {
  recipientsFlag,
  resolveServiceAudience,
  serviceRevisionFlag,
} from "../lib/service-audience";
import {
  inputContractIdFlag,
  publicationIdFlag,
  resolveTemplateReference,
} from "../lib/template-reference";

type JsonRecord = { readonly [x: string]: JsonValue };

/** Ergonomic input for `Campaigns.create`, derived from the SDK facade. */
type CampaignsCreateRequestJson = Parameters<typeof Campaigns.create>[0];
/** Ergonomic input for `Campaigns.update`, minus the `id` passed separately. */
type CampaignsUpdateRequestJson = Omit<Parameters<typeof Campaigns.update>[0], "id">;
type AudienceInput = CampaignsCreateRequestJson["audience"];
type Audience = Effect.Success<ReturnType<typeof Campaigns.get>>["audience"];

const CAMPAIGN_STATUSES = ["draft", "archived"] as const;
const RUN_STATUSES = [
  "scheduled",
  "resolving",
  "dispatching",
  "paused",
  "completed",
  "cancelled",
  "failed",
] as const;
const RECIPIENT_STATUSES = ["pending", "dispatching", "dispatched", "failed", "skipped"] as const;
const ABSOLUTE_INSTANT_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const isAbsoluteInstant = (value: string): boolean => {
  const match = ABSOLUTE_INSTANT_PATTERN.exec(value);
  if (!match || Number.isNaN(Date.parse(value))) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const calendarDate = new Date(Date.UTC(year, month - 1, day));
  return (
    calendarDate.getUTCFullYear() === year &&
    calendarDate.getUTCMonth() === month - 1 &&
    calendarDate.getUTCDate() === day
  );
};

/**
 * Flatten repeated and comma-separated flag values into a clean tag list.
 * `--include-tags a,b --include-tags c` and `--include-tags a --include-tags b`
 * both collapse to `["a", "b", ...]`. Pure so it can be unit-tested.
 */
export const parseTagList = (values: ReadonlyArray<string>): ReadonlyArray<string> =>
  values.flatMap((value) =>
    value
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0),
  );

/** A topic audience from resolved flags, leaving out the narrowing nobody asked for. */
export const topicAudience = (
  topicId: string,
  narrowing: {
    readonly includeTags: ReadonlyArray<string>;
    readonly excludeTags: ReadonlyArray<string>;
    readonly contactIds: ReadonlyArray<string>;
  },
) => {
  const given = (values: ReadonlyArray<string>) => (values.length > 0 ? [...values] : undefined);
  return {
    topicId,
    includeTags: given(narrowing.includeTags),
    excludeTags: given(narrowing.excludeTags),
    contactIds: given(narrowing.contactIds),
  };
};

interface Sender {
  readonly email: string;
  readonly name?: string;
}

const resolveSender = (from: Option.Option<string>, fromName: Option.Option<string>) =>
  Effect.gen(function* () {
    const email = Option.getOrUndefined(from);
    const name = Option.getOrUndefined(fromName);
    if (email === undefined) {
      if (name === undefined) return undefined;
      return yield* new CliUsageError({
        code: "from_required",
        message: "--from-name applies with --from.",
      });
    }
    return { email, ...(name === undefined ? {} : { name }) };
  });

/** Clean inputs for an email campaign, already resolved from flags. */
export interface CampaignCreateInput {
  readonly name: string;
  readonly subject: string | undefined;
  readonly preheader?: string | undefined;
  readonly issue?: IssuePin | undefined;
  readonly html: string | undefined;
  readonly text: string | undefined;
  readonly templateId: string | undefined;
  readonly publicationId: string | undefined;
  readonly inputContractId: string | undefined;
  readonly templateSlug: string | undefined;
  readonly templateData: JsonRecord | undefined;
  readonly audience: AudienceInput;
  readonly pageSize: number | undefined;
  readonly pilotSize?: number | undefined;
  readonly from?: Sender | undefined;
  readonly tracking: { readonly opens?: boolean; readonly clicks?: boolean } | undefined;
}

/**
 * Assemble the `campaigns.create` email payload from resolved flags. Pure so the
 * flag-to-request mapping can be unit-tested without the network.
 */
export const assembleCampaignCreatePayload = (
  input: CampaignCreateInput,
): CampaignsCreateRequestJson => {
  const hasPolicy = input.pageSize !== undefined || input.pilotSize !== undefined;
  return {
    name: input.name,
    channel: "email",
    content: {
      channel: "email",
      ...(input.issue === undefined ? {} : { issue: input.issue }),
      ...(input.from === undefined ? {} : { from: input.from }),
      email: {
        subject: input.subject,
        ...(input.preheader === undefined ? {} : { preheader: input.preheader }),
        html: input.html,
        text: input.text,
        templateId: input.templateId,
        ...(input.publicationId === undefined ? {} : { publicationId: input.publicationId }),
        ...(input.inputContractId === undefined ? {} : { inputContractId: input.inputContractId }),
        templateSlug: input.templateSlug,
        templateData: input.templateData,
        ...(input.tracking === undefined ? {} : { tracking: input.tracking }),
      },
    },
    audience: input.audience,
    policy: hasPolicy
      ? {
          pageSize: input.pageSize,
          ...(input.pilotSize === undefined ? {} : { pilotSize: input.pilotSize }),
        }
      : undefined,
  };
};

const parseTemplateData = (
  raw: Option.Option<string>,
): Effect.Effect<JsonRecord | undefined, SamvaCliError> =>
  Option.match(raw, {
    onNone: () => Effect.void.pipe(Effect.as(undefined)),
    onSome: (value) =>
      Effect.try({
        try: () => JSON.parse(value) as unknown,
        catch: () => new SamvaCliError({ message: "--template-data must be a JSON object." }),
      }).pipe(
        Effect.flatMap((parsed) =>
          Predicate.isObject(parsed)
            ? Effect.succeed(parsed as JsonRecord)
            : Effect.fail(new SamvaCliError({ message: "--template-data must be a JSON object." })),
        ),
      ),
  });

const issuePathFlag = Flag.String("issue-path").pipe(
  Flag.withDescription("Saved Markdown issue path in the audience topic repository"),
  Flag.optional,
);
const issueCommitFlag = Flag.String("issue-commit").pipe(
  Flag.withDescription("Exact saved Git commit from newsletters issues save"),
  Flag.optional,
);
const preheaderFlag = Flag.String("preheader").pipe(
  Flag.withDescription("Email preview text; an issue supplies its own preheader"),
  Flag.optional,
);
const resolveIssue = (
  path: Option.Option<string>,
  commit: Option.Option<string>,
  mixed: readonly Option.Option<string>[],
) =>
  Effect.gen(function* () {
    if (Option.isNone(path) && Option.isNone(commit)) return undefined;
    if (Option.isNone(path) || Option.isNone(commit))
      return yield* new CliUsageError({
        code: "issue_pin_required",
        message:
          "Pass --issue-path and --issue-commit together, using the commit from samva newsletters issues save.",
      });
    if (mixed.some(Option.isSome))
      return yield* new CliUsageError({
        code: "mixed_issue_content",
        message:
          "An issue supplies its subject, preheader and body. Omit --subject, --preheader, --html, --text and template reference flags.",
      });
    return yield* Schema.decodeEffect(IssuePin)({ path: path.value, commit: commit.value }).pipe(
      Effect.mapError(
        () =>
          new CliUsageError({
            code: "invalid_issue_pin",
            message:
              "Use --issue-path issues/<name>.md and --issue-commit <40-character lowercase Git SHA>.",
          }),
      ),
    );
  });

const nameFlag = Flag.String("name").pipe(Flag.withDescription("Campaign name"));
const subjectFlag = Flag.String("subject").pipe(
  Flag.withDescription("Email subject line"),
  Flag.optional,
);
const htmlFlag = Flag.String("html").pipe(Flag.withDescription("HTML body"), Flag.optional);
const textFlag = Flag.String("text").pipe(Flag.withDescription("Plain-text body"), Flag.optional);
const templateIdFlag = Flag.String("template-id").pipe(
  Flag.withDescription("Template id to render instead of inline body"),
  Flag.optional,
);
const templateSlugFlag = Flag.String("template-slug").pipe(
  Flag.withDescription("Template handle to render instead of inline body, e.g. welcome-email"),
  Flag.optional,
);
const templateDataFlag = Flag.String("template-data").pipe(
  Flag.withDescription("JSON object of variables for the template"),
  Flag.optional,
);
const includeTagsFlag = Flag.String("include-tags").pipe(
  Flag.withDescription("Contact tags to include (comma-separated or repeated)"),
  Flag.atLeast(0),
);
const excludeTagsFlag = Flag.String("exclude-tags").pipe(
  Flag.withDescription(
    "Contact tags to exclude from the include set (comma-separated or repeated)",
  ),
  Flag.atLeast(0),
);
const contactIdsFlag = Flag.String("contact-ids").pipe(
  Flag.withDescription("Explicit contact ids to target (comma-separated or repeated)"),
  Flag.atLeast(0),
);
const topicIdFlag = Flag.String("topic-id").pipe(
  Flag.withDescription("Topic whose subscription eligibility defines the audience"),
  Flag.optional,
);
const pageSizeFlag = Flag.Int("page-size").pipe(
  Flag.withDescription("Recipients dispatched per batch"),
  Flag.optional,
);
const pilotSizeFlag = Flag.Int("pilot-size").pipe(
  Flag.withSchema(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: SERVICE_AUDIENCE_MAX_RECIPIENTS })),
  ),
  Flag.withDescription(
    `Service announcements only, 1 to ${SERVICE_AUDIENCE_MAX_RECIPIENTS.toLocaleString("en-US")}: the run emails at most this many recipients, then pauses until you run campaigns runs resume --continue-pilot. --page-size is not a checkpoint`,
  ),
  Flag.optional,
);
const dryRunFlag = Flag.Boolean("dry-run").pipe(
  Flag.withDescription("Validate inputs and print the request payload without calling the API"),
  Flag.withDefault(false),
);
const trackOpensFlag = Flag.Literals("track-opens", ["on", "off"]).pipe(
  Flag.withDescription("Override open tracking for campaign sends; recipient opt-out wins"),
  Flag.optional,
);
const trackClicksFlag = Flag.Literals("track-clicks", ["on", "off"]).pipe(
  Flag.withDescription("Override click tracking for campaign sends; recipient opt-out wins"),
  Flag.optional,
);
const atFlag = Flag.String("at").pipe(
  Flag.withDescription("Absolute run start instant as ISO 8601 (defaults to now)"),
  Flag.optional,
);
const idempotencyKeyFlag = Flag.String("idempotency-key").pipe(
  Flag.withDescription("Organization-scoped key so retries return the original run"),
  Flag.optional,
);

const campaignStatusFlag = Flag.Literals("status", CAMPAIGN_STATUSES).pipe(
  Flag.withDescription("Filter by status"),
  Flag.optional,
);
const runStatusFlag = Flag.Literals("status", RUN_STATUSES).pipe(
  Flag.withDescription("Filter by run status"),
  Flag.optional,
);
const recipientStatusFlag = Flag.Literals("status", RECIPIENT_STATUSES).pipe(
  Flag.withDescription("Filter by recipient status"),
  Flag.optional,
);
const cursorFlag = Flag.String("cursor").pipe(
  Flag.withDescription("Resume after this nextCursor from a previous page"),
  Flag.optional,
);
const limitFlag = Flag.Int("limit").pipe(Flag.withDescription("Items per page"), Flag.optional);
const allFlag = Flag.Boolean("all").pipe(
  Flag.withDescription("Traverse every page (requires --jsonl)"),
  Flag.withDefault(false),
);

const createFlags = {
  name: nameFlag,
  subject: subjectFlag,
  preheader: preheaderFlag,
  issuePath: issuePathFlag,
  issueCommit: issueCommitFlag,
  html: htmlFlag,
  text: textFlag,
  templateId: templateIdFlag,
  publicationId: publicationIdFlag,
  inputContractId: inputContractIdFlag,
  templateSlug: templateSlugFlag,
  templateData: templateDataFlag,
  from: fromFlag,
  fromName: fromNameFlag,
  includeTags: includeTagsFlag,
  excludeTags: excludeTagsFlag,
  contactIds: contactIdsFlag,
  topicId: Flag.String("topic-id").pipe(
    Flag.withDescription("Topic for this audience; required unless --service-revision is given"),
    Flag.optional,
  ),
  serviceRevision: serviceRevisionFlag,
  recipients: recipientsFlag,
  namespace: namespaceFlag("create"),
  pageSize: pageSizeFlag,
  pilotSize: pilotSizeFlag,
  trackOpens: trackOpensFlag,
  trackClicks: trackClicksFlag,
  dryRun: dryRunFlag,
  json: jsonFlag,
};

const isAnnouncement = <A extends { readonly kind?: "topic" | "service" | null | undefined }>(
  audience: A,
): audience is Extract<A, { readonly kind: "service" }> => audience.kind === "service";

const announcementFields = (revision: string, recipients: number) =>
  [
    ["Audience", "Service announcement"],
    ["Revision", revision],
    ["Recipients", String(recipients)],
  ] as const;

const topicFields = (audience: {
  readonly topicId: string;
  readonly includeTags?: ReadonlyArray<string> | null | undefined;
  readonly excludeTags?: ReadonlyArray<string> | null | undefined;
  readonly contactIds?: ReadonlyArray<string> | null | undefined;
}) =>
  [
    ["Topic", audience.topicId],
    ["Include tags", (audience.includeTags ?? []).join(", ")],
    ["Exclude tags", (audience.excludeTags ?? []).join(", ")],
    ["Contact ids", (audience.contactIds ?? []).join(", ")],
  ] as const;

/** A dry run is often kept in a log, so it counts a service announcement's recipients. */
const withoutAddresses = (request: CampaignsCreateRequestJson) =>
  isAnnouncement(request.audience)
    ? {
        ...request,
        audience: { ...request.audience, recipients: request.audience.recipients.length },
      }
    : request;

const create = deriveOverride("create", createFlags, {
  prepare: (input) =>
    Effect.gen(function* () {
      const issue = yield* resolveIssue(input.issuePath, input.issueCommit, [
        input.subject,
        input.preheader,
        input.html,
        input.text,
        input.templateId,
        input.templateSlug,
        input.publicationId,
        input.inputContractId,
      ]);
      const htmlValue = Option.getOrUndefined(input.html);
      const textValue = Option.getOrUndefined(input.text);
      const templateIdValue = Option.getOrUndefined(input.templateId);
      const templateSlugValue = Option.getOrUndefined(input.templateSlug);
      const reference = yield* resolveTemplateReference({
        templateId: templateIdValue,
        publicationId: Option.getOrUndefined(input.publicationId),
        inputContractId: Option.getOrUndefined(input.inputContractId),
      });
      const templateDataValue = yield* parseTemplateData(input.templateData);
      const from = yield* resolveSender(input.from, input.fromName);

      if (templateIdValue && templateSlugValue) {
        return yield* new SamvaCliError({
          message: "Use either --template-id or --template-slug, not both.",
        });
      }
      const templateRefValue = templateSlugValue ?? templateIdValue;

      if (
        templateRefValue &&
        (Option.isSome(input.subject) || Option.isSome(input.preheader) || htmlValue || textValue)
      ) {
        return yield* new SamvaCliError({
          message:
            "Choose one content source: a template, or inline --subject with --html (and optional --text).",
        });
      }
      if (issue === undefined && !templateRefValue && Option.isNone(input.subject)) {
        return yield* new SamvaCliError({
          message: "Provide --subject with inline --html, or reference a published template.",
        });
      }
      if (issue === undefined && !templateRefValue && !htmlValue) {
        return yield* new SamvaCliError({
          message: "Provide --html for inline email; --text is an optional fallback.",
        });
      }

      const narrowing = {
        includeTags: parseTagList(input.includeTags),
        excludeTags: parseTagList(input.excludeTags),
        contactIds: parseTagList(input.contactIds),
      };
      const announcement = yield* resolveServiceAudience({
        topicId: input.topicId,
        revision: input.serviceRevision,
        recipients: input.recipients,
        narrowed: Object.values(narrowing).some((values) => values.length > 0),
      });
      if (announcement === undefined && Option.isNone(input.topicId))
        return yield* new CliUsageError({
          code: "audience_required",
          message:
            "Pass --topic-id, or --service-revision with --recipients for a service announcement.",
        });
      if (announcement === undefined && Option.isSome(input.namespace))
        return yield* new CliUsageError({
          code: "topic_namespace",
          message: "A topic campaign takes its topic's namespace. Omit --namespace.",
        });
      if (announcement === undefined && Option.isSome(input.pilotSize))
        return yield* new CliUsageError({
          code: "topic_pilot",
          message: "Only a service announcement has a pilot. Omit --pilot-size.",
        });

      return assembleCampaignCreatePayload({
        name: input.name,
        subject: Option.getOrUndefined(input.subject),
        preheader: Option.getOrUndefined(input.preheader),
        issue,
        html: htmlValue,
        text: textValue,
        templateId: templateIdValue,
        publicationId: reference.publicationId,
        inputContractId: reference.inputContractId,
        templateSlug: templateSlugValue,
        templateData: templateDataValue,
        audience:
          announcement === undefined
            ? topicAudience(Option.getOrThrow(input.topicId), narrowing)
            : { ...announcement, ...namespaceField(input.namespace) },
        pageSize: Option.getOrUndefined(input.pageSize),
        pilotSize: Option.getOrUndefined(input.pilotSize),
        from,
        tracking:
          Option.isSome(input.trackOpens) || Option.isSome(input.trackClicks)
            ? {
                ...(Option.isSome(input.trackOpens)
                  ? { opens: input.trackOpens.value === "on" }
                  : {}),
                ...(Option.isSome(input.trackClicks)
                  ? { clicks: input.trackClicks.value === "on" }
                  : {}),
              }
            : undefined,
      });
    }),
  call: (request) => Campaigns.create(request),
  failure: "Failed to create campaign",
  preview: {
    data: (request) => ({ dryRun: true, request: withoutAddresses(request) }),
    render: (request) =>
      Effect.gen(function* () {
        yield* Effect.logInfo("Dry run — no campaign created.\n");
        yield* printFields([
          ["Name", request.name],
          ...(isAnnouncement(request.audience)
            ? announcementFields(request.audience.revision, request.audience.recipients.length)
            : topicFields(request.audience)),
        ]);
        yield* Console.log(
          `\nPayload:\n${truncateForDisplay(JSON.stringify(withoutAddresses(request), null, 2))}`,
        );
      }),
  },
  render: (data) =>
    Effect.gen(function* () {
      yield* Effect.logInfo("Campaign created.\n");
      yield* printFields([
        ["ID", data.id],
        ["Name", data.name],
        ["Channel", data.channel],
        ["Definition", data.definition.state],
      ]);
      yield* Effect.logInfo(`\nCreate a run:  samva campaigns runs create ${data.id}`);
    }),
}).pipe(
  Command.withDescription(
    "Create an email campaign for a topic's subscribers, or a service announcement for named recipients",
  ),
  Command.withExamples([
    {
      command:
        'samva campaigns create --name "Terms update" --template-slug terms-update --service-revision terms-2027-03 --recipients accounts.json',
      description: "Service announcement; needs announcements:send",
    },
    {
      command:
        'samva campaigns create --topic-id tpc_1234567890abcdef --name "Spring launch" --subject "We are live" --html "<h1>Hi</h1>" --include-tags newsletter,customers',
      description: "Campaign to tagged contacts",
    },
    {
      command:
        'samva campaigns create --topic-id tpc_1234567890abcdef --name "VIP note" --subject Hi --html "<p>Hello</p>" --text Hello --contact-ids c_1 --contact-ids c_2 --dry-run',
      description: "Target explicit contacts and preview the payload",
    },
  ]),
);

const listFlags = {
  status: campaignStatusFlag,
  revision: Flag.String("revision").pipe(
    Flag.withSchema(ServiceAudience.ServiceRevision),
    Flag.withDescription(
      "Only the service announcement created with this revision; add --namespace when several namespaces use it",
    ),
    Flag.optional,
  ),
  namespace: Flag.String("namespace").pipe(
    Flag.withSchema(NamespaceId),
    Flag.withDescription("Only service announcements in this namespace (ns_...)"),
    Flag.optional,
  ),
  cursor: cursorFlag,
  limit: limitFlag,
  all: allFlag,
  json: jsonFlag,
};

const list = deriveOverride("list", listFlags, {
  mapInput: (input) => ({
    status: Option.getOrUndefined(input.status),
    revision: Option.getOrUndefined(input.revision),
    ...namespaceField(input.namespace),
    cursor: Option.getOrUndefined(input.cursor),
    limit: Option.getOrUndefined(input.limit),
  }),
  call: (request) => Campaigns.list.page(request),
  failure: "Could not list campaigns",
  mapOutput: (data) => ({ ...data, items: data.items.map(withoutSeries) }),
  paginate: {
    start: (request) => request.cursor,
    withCursor: (request, cursor) => ({ ...request, cursor }),
    mapItem: withoutSeries,
  },
  render: (data, input) =>
    Effect.gen(function* () {
      if (data.items.length === 0) {
        const filtered = [input.status, input.revision, input.namespace].some(Option.isSome);
        return yield* Console.log(
          filtered
            ? "No campaigns matched."
            : "No campaigns yet. Create one with `samva campaigns create`.",
        );
      }
      for (const campaign of data.items) {
        yield* printFields([
          ["ID", campaign.id],
          ["Name", campaign.name],
          ["Channel", campaign.channel],
          ["Definition", campaign.definition.state],
        ]);
        yield* Console.log("");
      }
      if (data.nextCursor !== null) yield* printFields([["Next cursor", data.nextCursor]]);
    }),
}).pipe(
  Command.withDescription("List campaigns"),
  Command.withExamples([
    { command: "samva campaigns list" },
    { command: "samva campaigns list --status draft --json" },
    {
      command: "samva campaigns list --revision terms-2027-03",
      description: "Find a service announcement by its revision",
    },
    { command: "samva campaigns list --all --jsonl", description: "Stream every page as JSONL" },
  ]),
);

const printCampaign = (campaign: {
  readonly id: string;
  readonly name: string;
  readonly channel: string;
  readonly definition: { readonly state: string };
  readonly audience: Audience;
  readonly createdAt: string;
  readonly updatedAt: string;
}) =>
  printFields([
    ["ID", campaign.id],
    ["Name", campaign.name],
    ["Channel", campaign.channel],
    ["Definition", campaign.definition.state],
    ...(isAnnouncement(campaign.audience)
      ? [
          ...announcementFields(campaign.audience.revision, campaign.audience.inputs),
          ["Addresses", String(campaign.audience.destinations)] as const,
          ["Duplicates", String(campaign.audience.duplicates)] as const,
          ["Invalid", String(campaign.audience.invalid)] as const,
        ]
      : topicFields(campaign.audience)),
    ["Created", campaign.createdAt],
    ["Updated", campaign.updatedAt],
  ]);

const get = deriveOverride(
  "get",
  { id: Argument.String("id"), json: jsonFlag },
  {
    mapInput: (input) => ({ id: input.id }),
    call: (request) => Campaigns.get(request),
    failure: "Could not fetch campaign",
    render: (data) => printCampaign(data),
  },
).pipe(
  Command.withDescription("Show a campaign by id"),
  Command.withExamples([{ command: "samva campaigns get camp_abc123" }]),
);

const updateFlags = {
  id: Argument.String("id"),
  name: Flag.String("name").pipe(Flag.withDescription("New campaign name"), Flag.optional),
  subject: subjectFlag,
  preheader: preheaderFlag,
  issuePath: issuePathFlag,
  issueCommit: issueCommitFlag,
  html: htmlFlag,
  text: textFlag,
  templateId: templateIdFlag,
  publicationId: publicationIdFlag,
  inputContractId: inputContractIdFlag,
  templateSlug: templateSlugFlag,
  templateData: templateDataFlag,
  includeTags: includeTagsFlag,
  excludeTags: excludeTagsFlag,
  contactIds: contactIdsFlag,
  topicId: topicIdFlag,
  pageSize: pageSizeFlag,
  trackOpens: trackOpensFlag,
  trackClicks: trackClicksFlag,
  json: jsonFlag,
};

const update = deriveOverride("update", updateFlags, {
  prepare: (input) =>
    Effect.gen(function* () {
      const issue = yield* resolveIssue(input.issuePath, input.issueCommit, [
        input.subject,
        input.preheader,
        input.html,
        input.text,
        input.templateId,
        input.templateSlug,
        input.publicationId,
        input.inputContractId,
      ]);
      const htmlValue = Option.getOrUndefined(input.html);
      const textValue = Option.getOrUndefined(input.text);
      const templateIdValue = Option.getOrUndefined(input.templateId);
      const reference = yield* resolveTemplateReference({
        templateId: templateIdValue,
        publicationId: Option.getOrUndefined(input.publicationId),
        inputContractId: Option.getOrUndefined(input.inputContractId),
      });
      const templateSlugValue = Option.getOrUndefined(input.templateSlug);
      if (templateIdValue && templateSlugValue) {
        return yield* new SamvaCliError({
          message: "Use either --template-id or --template-slug, not both.",
        });
      }
      const templateDataValue = yield* parseTemplateData(input.templateData);
      const templateRefValue = templateSlugValue ?? templateIdValue;
      const hasContentFlags =
        issue !== undefined ||
        Option.isSome(input.preheader) ||
        Option.isSome(input.subject) ||
        Boolean(htmlValue || textValue || templateRefValue) ||
        Option.isSome(input.templateData) ||
        Option.isSome(input.publicationId) ||
        Option.isSome(input.inputContractId) ||
        Option.isSome(input.trackOpens) ||
        Option.isSome(input.trackClicks);
      if (
        templateRefValue &&
        (Option.isSome(input.subject) || Option.isSome(input.preheader) || htmlValue || textValue)
      ) {
        return yield* new SamvaCliError({
          message:
            "Choose one content source: a template, or inline --subject with --html (and optional --text).",
        });
      }
      if (
        issue === undefined &&
        hasContentFlags &&
        !templateRefValue &&
        Option.isNone(input.subject)
      ) {
        return yield* new SamvaCliError({
          message: "Provide --subject with inline --html, or reference a published template.",
        });
      }
      if (issue === undefined && hasContentFlags && !templateRefValue && !htmlValue) {
        return yield* new SamvaCliError({
          message: "Provide --html for inline email; --text is an optional fallback.",
        });
      }

      const includeTagsValue = parseTagList(input.includeTags);
      const excludeTagsValue = parseTagList(input.excludeTags);
      const contactIdsValue = parseTagList(input.contactIds);
      const hasAudience =
        Option.isSome(input.topicId) ||
        includeTagsValue.length > 0 ||
        excludeTagsValue.length > 0 ||
        contactIdsValue.length > 0;
      const hasPolicy = Option.isSome(input.pageSize);
      const hasContent = hasContentFlags;
      const tracking =
        Option.isSome(input.trackOpens) || Option.isSome(input.trackClicks)
          ? {
              ...(Option.isSome(input.trackOpens)
                ? { opens: input.trackOpens.value === "on" }
                : {}),
              ...(Option.isSome(input.trackClicks)
                ? { clicks: input.trackClicks.value === "on" }
                : {}),
            }
          : undefined;
      if (hasAudience && Option.isNone(input.topicId)) {
        return yield* new SamvaCliError({
          message:
            "A replacement audience requires --topic-id; include/exclude tags and contact ids narrow it.",
        });
      }
      if (!Option.isSome(input.name) && !hasContent && !hasAudience && !hasPolicy) {
        return yield* new SamvaCliError({
          message: "Provide at least one field to update. Run `samva campaigns update --help`.",
        });
      }

      const payload: CampaignsUpdateRequestJson = {
        name: Option.getOrUndefined(input.name),
        content: hasContent
          ? {
              channel: "email",
              ...(issue === undefined ? {} : { issue }),
              email: {
                subject: Option.getOrUndefined(input.subject),
                preheader: Option.getOrUndefined(input.preheader),
                html: htmlValue,
                text: textValue,
                templateId: templateIdValue,
                ...reference,
                templateSlug: templateSlugValue,
                templateData: templateDataValue,
                ...(tracking === undefined ? {} : { tracking }),
              },
            }
          : undefined,
        audience:
          hasAudience && Option.isSome(input.topicId)
            ? topicAudience(input.topicId.value, {
                includeTags: includeTagsValue,
                excludeTags: excludeTagsValue,
                contactIds: contactIdsValue,
              })
            : undefined,
        policy: hasPolicy
          ? {
              pageSize: Option.getOrUndefined(input.pageSize),
            }
          : undefined,
      };
      return { id: input.id, ...payload };
    }),
  call: (request) => Campaigns.update(request),
  failure: "Could not update campaign",
  render: (data) =>
    Effect.gen(function* () {
      yield* Effect.logInfo("Campaign updated. Definitions freeze after the first run.\n");
      yield* printCampaign(data);
    }),
}).pipe(
  Command.withDescription("Update a draft campaign before its first run"),
  Command.withExamples([
    { command: 'samva campaigns update camp_abc123 --name "August launch"' },
    {
      command:
        "samva campaigns update camp_abc123 --template-slug august-launch --topic-id tpc_1234567890abcdef --include-tags newsletter",
      description: "Replace content and audience while the definition is still editable",
    },
  ]),
);

const archive = deriveOverride(
  "archive",
  {
    id: Argument.String("id"),
    dryRun: Flag.Boolean("dry-run").pipe(Flag.withDefault(false)),
    yes: yesFlag(),
    json: jsonFlag,
  },
  {
    mapInput: (input) => ({ id: input.id }),
    call: (request) => Campaigns.archive(request),
    failure: "Could not archive campaign",
    preview: {
      data: (request) => ({ dryRun: true, action: "campaigns.archive", id: request.id }),
      render: (request) => Console.log(`[dry-run] Would archive campaign ${request.id}.`),
    },
    confirmation: (request) => ({
      message: `Archive campaign ${request.id}? It will no longer be eligible to run.`,
      nonInteractiveMessage:
        "Campaign archival requires --yes in non-interactive mode. Preview with --dry-run.",
    }),
    render: (data) =>
      Effect.gen(function* () {
        yield* Effect.logInfo("Campaign archived.\n");
        yield* printFields([
          ["ID", data.id],
          ["Name", data.name],
          ["Definition", data.definition.state],
        ]);
      }),
  },
).pipe(
  Command.withDescription("Archive a campaign"),
  Command.withExamples([
    { command: "samva campaigns archive camp_abc123 --dry-run" },
    { command: "samva campaigns archive camp_abc123 --yes" },
  ]),
);

const printRun = (
  run: {
    readonly id: string;
    readonly campaignId: string;
    readonly status: string;
    readonly scheduledFor: string;
    readonly startedAt: string | null;
    readonly completedAt: string | null;
    readonly totalRecipients: number | string;
    readonly dispatchedCount: number | string;
    readonly failedCount: number | string;
    readonly skippedCount: number | string;
    readonly skippedReasons?: ReadonlyArray<{ readonly reason: string; readonly count: number }>;
    readonly failureReason: string | null;
    readonly pendingCount?: number;
    readonly estimatedCompletionAt?: string | null;
    readonly holdReason?: string | null;
    readonly holdUntil?: string | null;
    readonly capacityWarning?: string | null;
    readonly policySnapshot?: { readonly pilotSize?: number | null };
    readonly pilotContinuedAt?: string | null;
  },
  options: { readonly warning: boolean } = { warning: true },
) =>
  printFields([
    ["Run ID", run.id],
    ["Campaign", run.campaignId],
    ["Status", run.status],
    ["Scheduled for", run.scheduledFor],
    ["Started", run.startedAt],
    ["Completed", run.completedAt],
    ["Recipients", String(run.totalRecipients)],
    ["Dispatched", String(run.dispatchedCount)],
    ["Failed", String(run.failedCount)],
    ["Skipped", String(run.skippedCount)],
    [
      "Skipped by reason",
      (run.skippedReasons ?? []).map(({ reason, count }) => `${reason} ${count}`).join(", "),
    ],
    ["Failure", run.failureReason],
    ...campaignPacingFields(run, options),
  ]);

/**
 * The schedule-time capacity warning is advisory: it goes to stderr and never fails the command.
 * The pacing fields are optional until the SDK's pinned public document carries them.
 */
const warnCapacity = (run: { readonly id: string; readonly capacityWarning?: string | null }) =>
  run.capacityWarning ? Console.error(`Warning: ${run.capacityWarning}`) : Effect.void;

const compositionFlags = {
  campaignId: Flag.String("campaign-id").pipe(
    Flag.withDescription(
      "Saved campaign (camp_...), as a run scheduled now would send it (a scheduled service announcement uses exactly what its run sends); takes no content or audience flags",
    ),
    Flag.optional,
  ),
  topicId: Flag.String("topic-id").pipe(
    Flag.withDescription("Topic owning the issue and the campaign audience"),
    Flag.optional,
  ),
  service: Flag.Boolean("service").pipe(
    Flag.withDescription("Treat the content as a service announcement, which has no topic"),
    Flag.withDefault(false),
  ),
  namespace: Flag.String("namespace").pipe(
    Flag.withSchema(NamespaceId),
    Flag.withDescription("Namespace (ns_...) a service announcement is sent for"),
    Flag.optional,
  ),
  issuePath: issuePathFlag,
  issueCommit: issueCommitFlag,
  subject: subjectFlag,
  preheader: preheaderFlag,
  html: htmlFlag,
  text: textFlag,
  templateId: templateIdFlag,
  templateSlug: templateSlugFlag,
  templateData: templateDataFlag,
  publicationId: publicationIdFlag,
  inputContractId: inputContractIdFlag,
  from: fromFlag,
  fromName: fromNameFlag,
  contactId: Flag.String("contact-id").pipe(
    Flag.withDescription(
      "Optional contact for personalization; tests still send to your account email",
    ),
    Flag.optional,
  ),
  dryRun: dryRunFlag,
  json: jsonFlag,
};

type CompositionInput = Command.Command.Config.Infer<typeof compositionFlags>;

const compositionAudience = Effect.fn("compositionAudience")(function* (input: CompositionInput) {
  if (input.service === Option.isSome(input.topicId))
    return yield* new CliUsageError({
      code: "audience_required",
      message: "Pass either --topic-id, or --service for a service announcement.",
    });
  if (Option.isSome(input.topicId)) {
    if (Option.isSome(input.namespace))
      return yield* new CliUsageError({
        code: "topic_namespace",
        message: "A topic campaign takes its topic's namespace. Omit --namespace.",
      });
    return { topicId: input.topicId.value };
  }
  if (Option.isSome(input.contactId))
    return yield* new CliUsageError({
      code: "service_contact",
      message: "Every recipient of a service announcement gets the same email. Omit --contact-id.",
    });
  return { kind: "service" as const, ...namespaceField(input.namespace) };
});

const savedCompositionRequest = (campaignId: string, input: CompositionInput) =>
  Effect.gen(function* () {
    const draftFlags = [
      input.topicId,
      input.namespace,
      input.issuePath,
      input.issueCommit,
      input.subject,
      input.preheader,
      input.html,
      input.text,
      input.templateId,
      input.templateSlug,
      input.templateData,
      input.publicationId,
      input.inputContractId,
      input.from,
      input.fromName,
    ];
    if (input.service || draftFlags.some(Option.isSome))
      return yield* new CliUsageError({
        code: "mixed_saved_campaign",
        message:
          "--campaign-id uses the saved campaign's content and audience. Omit the content, --topic-id, --service and --namespace flags.",
      });
    return { campaignId, contactId: Option.getOrUndefined(input.contactId) };
  });

const draftCompositionRequest = (input: CompositionInput) =>
  Effect.gen(function* () {
    const audience = yield* compositionAudience(input);
    const issue = yield* resolveIssue(input.issuePath, input.issueCommit, [
      input.subject,
      input.preheader,
      input.html,
      input.text,
      input.templateId,
      input.templateSlug,
      input.publicationId,
      input.inputContractId,
    ]);
    if (issue === undefined && Option.isSome(input.templateId) && Option.isSome(input.templateSlug))
      return yield* new CliUsageError({
        code: "mixed_templates",
        message: "Use either --template-id or --template-slug, not both.",
      });
    const hasTemplate = Option.isSome(input.templateId) || Option.isSome(input.templateSlug);
    if (hasTemplate && [input.subject, input.preheader, input.html, input.text].some(Option.isSome))
      return yield* new CliUsageError({
        code: "mixed_template_content",
        message: "Choose a template or inline --subject and --html.",
      });
    if (
      issue === undefined &&
      !hasTemplate &&
      (Option.isNone(input.subject) || Option.isNone(input.html))
    )
      return yield* new CliUsageError({
        code: "content_required",
        message:
          "Pass --issue-path with --issue-commit, a template, or inline --subject and --html.",
      });
    const reference = yield* resolveTemplateReference({
      templateId: Option.getOrUndefined(input.templateId),
      publicationId: Option.getOrUndefined(input.publicationId),
      inputContractId: Option.getOrUndefined(input.inputContractId),
    });
    const data = yield* parseTemplateData(input.templateData);
    const from = yield* resolveSender(input.from, input.fromName);
    return {
      audience,
      content: {
        channel: "email" as const,
        ...(issue === undefined ? {} : { issue }),
        ...(from === undefined ? {} : { from }),
        email: {
          subject: Option.getOrUndefined(input.subject),
          preheader: Option.getOrUndefined(input.preheader),
          html: Option.getOrUndefined(input.html),
          text: Option.getOrUndefined(input.text),
          templateId: Option.getOrUndefined(input.templateId),
          templateSlug: Option.getOrUndefined(input.templateSlug),
          ...reference,
          templateData: data,
        },
      },
      contactId: Option.getOrUndefined(input.contactId),
    };
  });

const compositionRequest = (input: CompositionInput) =>
  Effect.gen(function* () {
    return Option.isSome(input.campaignId)
      ? yield* savedCompositionRequest(input.campaignId.value, input)
      : yield* draftCompositionRequest(input);
  });

type CompositionRequest =
  | {
      readonly audience: { readonly topicId?: string };
      readonly content: { readonly issue?: { readonly path: string; readonly commit: string } };
    }
  | { readonly campaignId: string };

const compositionPreview = (action: string, label: string) => ({
  data: (request: CompositionRequest) => ({ dryRun: true, action, request }),
  render: (request: CompositionRequest) =>
    Effect.gen(function* () {
      yield* printFields([
        ["Action", label],
        ...("campaignId" in request
          ? [["Campaign", request.campaignId] as const]
          : [
              ["Audience", request.audience.topicId ?? "Service announcement"] as const,
              ["Issue", request.content.issue?.path] as const,
              ["Saved version", request.content.issue?.commit] as const,
            ]),
      ]);
      yield* Console.log(`\nPayload:\n${truncateForDisplay(JSON.stringify(request, null, 2))}`);
    }),
});

const preview = deriveOverride("preview", compositionFlags, {
  prepare: compositionRequest,
  call: (request) => Campaigns.preview(request),
  failure: "Could not preview campaign content",
  preview: compositionPreview("campaigns.preview", "Preview campaign content"),
  render: (result) =>
    Effect.gen(function* () {
      yield* printFields([
        ["Subject", result.subject],
        ["Preheader", result.preheader],
      ]);
      yield* Console.log(`\n${result.text}`);
    }),
}).pipe(
  Command.withDescription("Render a draft or saved campaign; sends nothing"),
  Command.withExamples([
    { command: "samva campaigns preview --campaign-id camp_abc123" },
    {
      command:
        "samva campaigns preview --topic-id tpc_1234567890abcdef --issue-path issues/october.md --issue-commit aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --json",
    },
  ]),
);

const sendTest = deriveOverride("test", compositionFlags, {
  prepare: compositionRequest,
  call: (request) => Campaigns.sendTest(request),
  failure: "Could not send campaign test",
  preview: compositionPreview("campaigns.sendTest", "Send campaign test"),
  render: (result) =>
    Effect.gen(function* () {
      yield* printFields([["Message ID", result.id]]);
      yield* Console.log(`Check delivery: samva messages get ${result.id}`);
    }),
}).pipe(
  Command.withDescription(
    "Send one real email of a draft or saved campaign to your own account address",
  ),
  Command.withExamples([
    { command: "samva campaigns test --campaign-id camp_abc123" },
    {
      command:
        "samva campaigns test --topic-id tpc_1234567890abcdef --issue-path issues/october.md --issue-commit aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --json",
    },
  ]),
);

const estimate = deriveOverride(
  "estimate",
  { campaignId: Argument.String("campaignId"), json: jsonFlag },
  {
    mapInput: (input) => ({
      audience: { kind: "service" as const, campaignId: input.campaignId },
      channel: "email" as const,
    }),
    call: (request) => Campaigns.estimateAudience(request),
    failure: "Could not estimate the audience",
    render: (data) =>
      printFields([
        ["Addresses", String(data.total)],
        ["Would receive it now", String(data.eligible)],
        ...data.excluded.map(
          ({ reason, count }) => [`Skipped · ${reason}`, String(count)] as const,
        ),
      ]),
  },
).pipe(
  Command.withDescription(
    "Count who a service announcement would reach now, and who it would skip",
  ),
  Command.withExamples([{ command: "samva campaigns estimate camp_abc123" }]),
);

const exclude = deriveOverride(
  "exclude",
  {
    campaignId: Argument.String("campaignId"),
    references: Flag.String("references").pipe(
      Flag.withDescription("Recipient references to exclude (comma-separated or repeated)"),
      Flag.atLeast(0),
    ),
    emails: Flag.String("emails").pipe(
      Flag.withDescription("Recipient addresses to exclude (comma-separated or repeated)"),
      Flag.atLeast(0),
    ),
    dryRun: dryRunFlag,
    yes: yesFlag(),
    json: jsonFlag,
  },
  {
    prepare: (input) =>
      Effect.gen(function* () {
        const references = parseTagList(input.references);
        const emails = parseTagList(input.emails);
        if (references.length === 0 && emails.length === 0)
          return yield* new CliUsageError({
            code: "exclusion_required",
            message: "Pass --references or --emails.",
          });
        return { id: input.campaignId, references, emails };
      }),
    call: (request) => Campaigns.excludeRecipients(request),
    failure: "Could not exclude recipients",
    preview: {
      data: (request) => ({
        dryRun: true,
        action: "campaigns.excludeRecipients",
        id: request.id,
        references: request.references,
        emails: request.emails.length,
      }),
      render: (request) =>
        Console.log(
          `[dry-run] Would exclude ${request.references.length + request.emails.length} recipients from campaign ${request.id}.`,
        ),
    },
    confirmation: (request) => ({
      message: `Exclude ${request.references.length + request.emails.length} recipients from campaign ${request.id}? This can't be undone.`,
      nonInteractiveMessage:
        "Excluding recipients requires --yes in non-interactive mode. Preview with --dry-run.",
    }),
    render: (data) =>
      printFields([
        ["Excluded", String(data.excluded)],
        ["Already settled", String(data.alreadySettled)],
        ["Unknown", String(data.unknown)],
      ]),
  },
).pipe(
  Command.withDescription(
    "Permanently exclude recipients from a service announcement, before or during its run",
  ),
  Command.withExamples([
    { command: "samva campaigns exclude camp_abc123 --references acct_1,acct_2 --yes" },
  ]),
);

const runCreate = deriveOverride(
  "create",
  {
    campaignId: Argument.String("campaignId"),
    at: atFlag,
    idempotencyKey: idempotencyKeyFlag,
    dryRun: dryRunFlag,
    json: jsonFlag,
  },
  {
    prepare: (input) =>
      Effect.gen(function* () {
        const atValue = Option.getOrUndefined(input.at);
        if (atValue !== undefined && !isAbsoluteInstant(atValue)) {
          return yield* new SamvaCliError({
            message:
              "--at must be an absolute ISO 8601 instant with Z or an offset, e.g. 2026-08-01T09:00:00Z.",
          });
        }
        return {
          id: input.campaignId,
          scheduledFor: atValue === undefined ? undefined : new Date(atValue),
        };
      }),
    call: (request, input) =>
      Campaigns.scheduleRun(request, {
        idempotencyKey: Option.getOrUndefined(input.idempotencyKey),
      }),
    failure: "Could not schedule run",
    preview: {
      data: (request, input) => ({
        dryRun: true,
        action: "campaigns.runs.create",
        campaignId: input.campaignId,
        scheduledFor: Option.getOrUndefined(input.at),
        idempotencyKey: Option.getOrUndefined(input.idempotencyKey),
      }),
      render: (_request, input) => {
        const atValue = Option.getOrUndefined(input.at);
        return Console.log(
          `[dry-run] Would create a run for campaign ${input.campaignId}${atValue ? ` at ${atValue}` : " now"}.`,
        );
      },
    },
    render: (data) =>
      Effect.gen(function* () {
        yield* Effect.logInfo("Run scheduled.\n");
        yield* printRun(data, { warning: false });
        yield* warnCapacity(data);
      }),
  },
).pipe(
  Command.withDescription("Create a run for a campaign (starts immediately without --at)"),
  Command.withExamples([
    { command: "samva campaigns runs create camp_abc123", description: "Start now" },
    {
      command: "samva campaigns runs create camp_abc123 --at 2026-08-01T09:00:00Z",
      description: "Start at a future time",
    },
  ]),
);

const runList = deriveOverride(
  "list",
  {
    campaignId: Argument.String("campaignId"),
    status: runStatusFlag,
    cursor: cursorFlag,
    limit: limitFlag,
    all: allFlag,
    json: jsonFlag,
  },
  {
    mapInput: (input) => ({
      id: input.campaignId,
      status: Option.getOrUndefined(input.status),
      cursor: Option.getOrUndefined(input.cursor),
      limit: Option.getOrUndefined(input.limit),
    }),
    call: (request) => Campaigns.listRuns.page(request),
    failure: "Could not list runs",
    paginate: {
      start: (request) => request.cursor,
      withCursor: (request, cursor) => ({ ...request, cursor }),
    },
    render: (data) =>
      Effect.gen(function* () {
        if (data.items.length === 0) {
          return yield* Console.log("No runs yet. Create one with `samva campaigns runs create`.");
        }
        for (const run of data.items) {
          yield* printFields([
            ["Run ID", run.id],
            ["Status", run.status],
            ["Scheduled for", run.scheduledFor],
            ["Dispatched", String(run.dispatchedCount)],
            ["Failed", String(run.failedCount)],
            ["Skipped", String(run.skippedCount)],
            [
              "Skipped by reason",
              run.skippedReasons.map(({ reason, count }) => `${reason} ${count}`).join(", "),
            ],
          ]);
          yield* Console.log("");
        }
        if (data.nextCursor !== null) yield* printFields([["Next cursor", data.nextCursor]]);
      }),
  },
).pipe(
  Command.withDescription("List runs for a campaign"),
  Command.withExamples([{ command: "samva campaigns runs list camp_abc123" }]),
);

const runGet = deriveOverride(
  "get",
  { campaignId: Argument.String("campaignId"), runId: Argument.String("runId"), json: jsonFlag },
  {
    mapInput: (input) => ({ id: input.campaignId, runId: input.runId }),
    call: (request) => Campaigns.getRun(request),
    failure: "Could not fetch run",
    render: (data) => printRun(data),
  },
).pipe(
  Command.withDescription("Show a campaign run"),
  Command.withExamples([{ command: "samva campaigns runs get camp_abc123 crun_def456" }]),
);

const report = deriveOverride(
  "report",
  { campaignId: Argument.String("campaignId"), runId: Argument.String("runId"), json: jsonFlag },
  {
    mapInput: (input) => ({ id: input.campaignId, runId: input.runId }),
    call: (request) => Campaigns.getRunReport(request),
    failure: "Could not fetch run report",
    render: (data) =>
      Effect.gen(function* () {
        yield* printFields([
          ["Campaign", data.campaignId],
          ["Run", data.runId],
          ["Recipients", data.totalRecipients],
          ["Dispatched", data.dispatchedCount],
          ["Failed", data.failedCount],
          ["Skipped", data.skippedCount],
          ["Delivered", data.deliveredCount],
          ["Hard bounces", data.hardBounceCount],
          ["Soft bounces", data.softBounceCount],
          ["Complaints", data.complaintCount],
          ["Unique opens (directional)", data.engagement.uniqueOpens],
          ["Unique clicks (directional)", data.engagement.uniqueClicks],
          ["Replies", data.replyCount],
        ]);
        yield* Console.log(
          "\nOpens and clicks are directional, with machine observations excluded.",
        );
        for (const topic of data.unsubscribesByTopic) {
          yield* printFields([[`Unsubscribes · ${topic.topicId}`, topic.count]]);
        }
        for (const skipped of data.skippedReasons) {
          yield* printFields([[`Skipped · ${skipped.reason}`, skipped.count]]);
        }
      }),
  },
).pipe(
  Command.withDescription(
    "Show an email run's recipient report; opens and clicks are directional unique-recipient counts with machine observations excluded, and --json keeps the engagement.measurement marker",
  ),
  Command.withExamples([
    { command: "samva campaigns report camp_abc123 crun_def456" },
    { command: "samva campaigns report camp_abc123 crun_def456 --json" },
  ]),
);

const runPause = deriveOverride(
  "pause",
  {
    campaignId: Argument.String("campaignId"),
    runId: Argument.String("runId"),
    dryRun: dryRunFlag,
    json: jsonFlag,
  },
  {
    mapInput: (input) => ({ id: input.campaignId, runId: input.runId }),
    call: (request) => Campaigns.pauseRun(request),
    failure: "Could not pause run",
    preview: {
      data: (request) => ({
        dryRun: true,
        action: "campaigns.runs.pause",
        campaignId: request.id,
        runId: request.runId,
      }),
      render: (request) => Console.log(`[dry-run] Would pause campaign run ${request.runId}.`),
    },
    render: (data) =>
      Effect.gen(function* () {
        yield* Effect.logInfo("Run paused.\n");
        yield* printRun(data.item);
      }),
  },
).pipe(
  Command.withDescription("Pause a running campaign run"),
  Command.withExamples([{ command: "samva campaigns runs pause camp_abc123 crun_def456" }]),
);

const runResume = deriveOverride(
  "resume",
  {
    campaignId: Argument.String("campaignId"),
    runId: Argument.String("runId"),
    continuePilot: Flag.Boolean("continue-pilot").pipe(
      Flag.withDescription(
        "Send the rest of a service announcement whose pilot is waiting for review",
      ),
      Flag.withDefault(false),
    ),
    dryRun: dryRunFlag,
    json: jsonFlag,
  },
  {
    mapInput: (input) => ({
      id: input.campaignId,
      runId: input.runId,
      ...(input.continuePilot ? { continuePilot: true } : {}),
    }),
    call: (request) => Campaigns.resumeRun(request),
    failure: "Could not resume run",
    preview: {
      data: (request) => ({
        dryRun: true,
        action: "campaigns.runs.resume",
        campaignId: request.id,
        runId: request.runId,
        ...(request.continuePilot ? { continuePilot: true } : {}),
      }),
      render: (request) =>
        Console.log(
          request.continuePilot
            ? `[dry-run] Would continue the pilot of campaign run ${request.runId} and send to everyone left.`
            : `[dry-run] Would resume campaign run ${request.runId}.`,
        ),
    },
    render: (data) =>
      Effect.gen(function* () {
        yield* Effect.logInfo("Run resumed.\n");
        yield* printRun(data.item);
      }),
  },
).pipe(
  Command.withDescription("Resume a paused campaign run"),
  Command.withExamples([
    { command: "samva campaigns runs resume camp_abc123 crun_def456" },
    {
      command: "samva campaigns runs resume camp_abc123 crun_def456 --continue-pilot",
      description: "After reviewing a pilot, send the rest",
    },
  ]),
);

const runCancel = deriveOverride(
  "cancel",
  {
    campaignId: Argument.String("campaignId"),
    runId: Argument.String("runId"),
    dryRun: Flag.Boolean("dry-run").pipe(Flag.withDefault(false)),
    yes: yesFlag(),
    json: jsonFlag,
  },
  {
    mapInput: (input) => ({ id: input.campaignId, runId: input.runId }),
    call: (request) => Campaigns.cancelRun(request),
    failure: "Could not cancel run",
    preview: {
      data: (request) => ({
        dryRun: true,
        action: "campaigns.runs.cancel",
        campaignId: request.id,
        runId: request.runId,
      }),
      render: (request) => Console.log(`[dry-run] Would cancel campaign run ${request.runId}.`),
    },
    confirmation: (request) => ({
      message: `Cancel campaign run ${request.runId}? Dispatches already in progress may still complete.`,
      nonInteractiveMessage:
        "Campaign run cancellation requires --yes in non-interactive mode. Preview with --dry-run.",
    }),
    render: (data) =>
      Effect.gen(function* () {
        yield* Effect.logInfo("Run cancelled.\n");
        yield* printRun(data.item);
      }),
  },
).pipe(
  Command.withDescription(
    "Cancel a campaign run (best effort once dispatch has started; terminal when scheduled)",
  ),
  Command.withExamples([
    { command: "samva campaigns runs cancel camp_abc123 crun_def456 --dry-run" },
    { command: "samva campaigns runs cancel camp_abc123 crun_def456 --yes" },
  ]),
);

const runRecipients = deriveOverride(
  "recipients",
  {
    campaignId: Argument.String("campaignId"),
    runId: Argument.String("runId"),
    status: recipientStatusFlag,
    cursor: cursorFlag,
    limit: limitFlag,
    all: allFlag,
    json: jsonFlag,
  },
  {
    mapInput: (input) => ({
      id: input.campaignId,
      runId: input.runId,
      status: Option.getOrUndefined(input.status),
      cursor: Option.getOrUndefined(input.cursor),
      limit: Option.getOrUndefined(input.limit),
    }),
    call: (request) => Campaigns.listRecipients.page(request),
    failure: "Could not list recipients",
    paginate: {
      start: (request) => request.cursor,
      withCursor: (request, cursor) => ({ ...request, cursor }),
    },
    render: (data) =>
      Effect.gen(function* () {
        if (data.items.length === 0) {
          return yield* Console.log("No recipients for this run.");
        }
        for (const recipient of data.items) {
          yield* printFields([
            ["Reference", recipient.reference],
            [
              "Contact",
              recipient.contact === null
                ? recipient.contactId
                : `${contactReferenceLabel(recipient.contact) ?? "Unnamed contact"} (${recipient.contactId})`,
            ],
            ["Status", recipient.status],
            ["Delivery", recipient.delivery?.outcome],
            ["Delivery time", recipient.delivery?.at],
            ["Message ID", recipient.messageId],
            ["Duplicate of", recipient.duplicateOf],
            ["Contact details", recipient.contactDetails],
            ["Skipped", recipient.skippedReason],
            ["Failure", recipient.failureReason],
          ]);
          yield* Console.log("");
        }
        if (data.nextCursor !== null) yield* printFields([["Next cursor", data.nextCursor]]);
      }),
  },
).pipe(
  Command.withDescription(
    "List recipients for a campaign run; not_added skips contacts outside the opt-out topic audience",
  ),
  Command.withExamples([
    { command: "samva campaigns runs recipients camp_abc123 crun_def456" },
    {
      command: "samva campaigns runs recipients camp_abc123 crun_def456 --status failed",
      description: "Only failed recipients",
    },
  ]),
);

const runsCommand = Command.make("runs").pipe(
  Command.withDescription("Manage campaign runs"),
  Command.withExamples([
    { command: "samva campaigns runs create camp_abc123", description: "Start a run now" },
    { command: "samva campaigns runs list camp_abc123", description: "List runs" },
  ]),
  Command.withSubcommands([
    runCreate,
    runList,
    runGet,
    runPause,
    runResume,
    runCancel,
    runRecipients,
  ]),
);

export const campaignsCommand = Command.make("campaigns").pipe(
  Command.withDescription("Create and operate audience-targeted campaigns"),
  Command.withExamples([
    {
      command:
        'samva campaigns create --topic-id tpc_1234567890abcdef --name "Spring launch" --subject Hi --html "<h1>Hi</h1>" --include-tags newsletter',
      description: "Create a campaign",
    },
    { command: "samva campaigns runs create camp_abc123", description: "Create a run" },
  ]),
  Command.withSubcommands([
    create,
    list,
    get,
    update,
    archive,
    preview,
    sendTest,
    estimate,
    exclude,
    report,
    runsCommand,
  ]),
);
