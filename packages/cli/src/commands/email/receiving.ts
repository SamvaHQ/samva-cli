import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Email from "samva/effect/email";

import { CliUsageError, SamvaCliError } from "../../errors";
import { deriveOverride } from "../../lib/derive/curated";
import { jsonFlag, printFields } from "../../lib/output";

const destinationLabel = (destination: {
  readonly endpointId: string | null;
  readonly forwardingRules: number;
  readonly mailboxes: number;
}): string => {
  const parts = [
    destination.endpointId === null ? [] : [`webhook ${destination.endpointId}`],
    destination.forwardingRules === 0
      ? []
      : [
          `${destination.forwardingRules} forwarding rule${destination.forwardingRules === 1 ? "" : "s"}`,
        ],
    destination.mailboxes === 0
      ? []
      : [`${destination.mailboxes} mailbox${destination.mailboxes === 1 ? "" : "es"}`],
  ].flat();
  return parts.length === 0 ? "none (mail to unknown addresses is dropped)" : parts.join(", ");
};

const mxLabel = (mx: {
  readonly state: string;
  readonly expected: { readonly exchange: string };
  readonly current: ReadonlyArray<{ readonly exchange: string }>;
}): string => {
  switch (mx.state) {
    case "pointing-here":
      return `points at ${mx.expected.exchange}`;
    case "elsewhere":
      return `routes mail to ${mx.current[0]?.exchange ?? "another provider"}; set it to ${mx.expected.exchange}`;
    case "missing":
      return `no MX record; add ${mx.expected.exchange}`;
    default:
      return "could not be looked up; try again";
  }
};

const status = deriveOverride(
  "status",
  {
    domainId: Argument.String("domain-id").pipe(Argument.withDescription("Sending domain id")),
    json: jsonFlag,
  },
  {
    mapInput: ({ domainId }) => ({ id: domainId }),
    call: (request) => Email.getReceivingStatus(request),
    failure: "Could not get receiving status",
    render: (data) =>
      Effect.gen(function* () {
        const mark = (satisfied: boolean) => (satisfied ? "done" : "todo");
        yield* printFields([
          ["Domain", data.domain],
          ["1. Sending", `${mark(data.sending.satisfied)} (${data.sending.phase})`],
          ["Destinations", destinationLabel(data.destination)],
          [
            "2. Receiving",
            `${mark(data.receiving.satisfied)}${data.receiving.catchAll ? " (catch-all)" : ""}`,
          ],
          [`3. Inbound MX`, `${mark(data.mx.satisfied)} ${data.receivingHost} ${mxLabel(data.mx)}`],
          ["Ready", data.ready ? "yes" : "no"],
        ]);
      }),
  },
).pipe(
  Command.withDescription(
    "Report each prerequisite for receiving a domain's mail at Samva, in order, with a live MX lookup",
  ),
  Command.withExamples([{ command: "samva email receiving status $DOMAIN_ID --json" }]),
);

const enable = deriveOverride(
  "enable",
  {
    domainId: Argument.String("domain-id").pipe(Argument.withDescription("Sending domain id")),
    address: Flag.String("address").pipe(
      Flag.withDescription(
        "Exact recipient address to receive (repeatable); omit it with --catch-all to keep the saved ones",
      ),
      Flag.atLeast(0),
    ),
    catchAll: Flag.Boolean("catch-all").pipe(
      Flag.withDescription(
        "Receive every address on the domain; mail without a destination is dropped",
      ),
      Flag.withDefault(false),
    ),
    endpoint: Flag.String("endpoint").pipe(
      Flag.withDescription(
        "Webhook endpoint id that receives message.received for a catch-all domain",
      ),
      Flag.optional,
    ),
    dryRun: Flag.Boolean("dry-run").pipe(
      Flag.withDescription("Print the provider setup request without calling the API"),
      Flag.withDefault(false),
    ),
    json: jsonFlag,
  },
  {
    prepare: ({ domainId, address, catchAll, endpoint }) =>
      Effect.gen(function* () {
        if (address.length === 0 && !catchAll) {
          return yield* new SamvaCliError({
            message:
              "Pass --address for each exact recipient, or --catch-all for the whole domain.",
          });
        }
        const endpointId = Option.getOrUndefined(endpoint);
        if (endpointId !== undefined && !catchAll) {
          return yield* new SamvaCliError({
            message: "--endpoint names the catch-all webhook, so it needs --catch-all.",
          });
        }
        return {
          id: domainId,
          catchAll,
          // The API reads an empty list as clearing the saved addresses, so none passed sends none.
          ...(address.length === 0 ? {} : { addresses: [...address] }),
          ...(endpointId === undefined ? {} : { endpointId }),
        };
      }),
    call: (request) => Email.enableReceiving(request),
    failure: "Could not enable receiving",
    preview: {
      data: (request) => ({
        dryRun: true,
        action: "email.receiving.enable",
        domainId: request.id,
        request: {
          catchAll: request.catchAll,
          ...(request.addresses === undefined ? {} : { addresses: request.addresses }),
          ...(request.endpointId === undefined ? {} : { endpointId: request.endpointId }),
        },
      }),
      render: (request) =>
        Console.log(
          `[dry-run] Would enable receiving for ${request.id} (${[
            ...(request.catchAll ? ["catch-all"] : []),
            ...(request.addresses ?? ["saved addresses unchanged"]),
          ].join(", ")}).`,
        ),
    },
    render: (data) => printFields([["Recipients", data.recipients.join(", ")]]),
  },
).pipe(
  Command.withDescription(
    "Enable inbound receiving for a verified domain. Catch-all accepts every address; mail without a mailbox, forwarding rule, or webhook is dropped",
  ),
  Command.withExamples([
    {
      command: "samva email receiving enable $DOMAIN_ID --catch-all --endpoint $ENDPOINT_ID",
    },
    {
      command: "samva email receiving enable $DOMAIN_ID --catch-all",
    },
    {
      command: "samva email receiving enable $DOMAIN_ID --address replies@example.com --dry-run",
    },
    {
      command: "samva email receiving enable $DOMAIN_ID --address replies@example.com",
    },
  ]),
);

const update = deriveOverride(
  "update",
  {
    domainId: Argument.String("domain-id").pipe(Argument.withDescription("Receiving domain id")),
    endpoint: Flag.String("endpoint").pipe(
      Flag.withDescription("Webhook endpoint id for catch-all delivery"),
      Flag.optional,
    ),
    clearEndpoint: Flag.Boolean("clear-endpoint").pipe(
      Flag.withDescription("Remove the webhook so forwarding rules and mailboxes receive mail"),
      Flag.withDefault(false),
    ),
    unknownRecipientMailbox: Flag.String("unknown-recipient-mailbox").pipe(
      Flag.withDescription("Active mailbox on this domain for unknown recipient addresses"),
      Flag.optional,
    ),
    clearUnknownRecipientMailbox: Flag.Boolean("clear-unknown-recipient-mailbox").pipe(
      Flag.withDescription("Drop unknown recipient mail when no webhook is configured"),
      Flag.withDefault(false),
    ),
    dryRun: Flag.Boolean("dry-run").pipe(
      Flag.withDescription("Print the configuration update without calling the API"),
      Flag.withDefault(false),
    ),
    json: jsonFlag,
  },
  {
    prepare: ({
      domainId,
      endpoint,
      clearEndpoint,
      unknownRecipientMailbox,
      clearUnknownRecipientMailbox,
    }) =>
      Effect.gen(function* () {
        if (clearEndpoint && Option.isSome(endpoint)) {
          return yield* new CliUsageError({
            code: "receiving_update_endpoint_conflict",
            message: "Pass either --endpoint or --clear-endpoint, not both.",
          });
        }
        if (clearUnknownRecipientMailbox && Option.isSome(unknownRecipientMailbox)) {
          return yield* new CliUsageError({
            code: "receiving_update_mailbox_conflict",
            message:
              "Pass either --unknown-recipient-mailbox or --clear-unknown-recipient-mailbox, not both.",
          });
        }
        const request = {
          domainId,
          ...(clearEndpoint
            ? { endpointId: null }
            : Option.isSome(endpoint)
              ? { endpointId: endpoint.value }
              : {}),
          ...(clearUnknownRecipientMailbox
            ? { unknownRecipientMailboxId: null }
            : Option.isSome(unknownRecipientMailbox)
              ? { unknownRecipientMailboxId: unknownRecipientMailbox.value }
              : {}),
        };
        if (
          !clearEndpoint &&
          Option.isNone(endpoint) &&
          !clearUnknownRecipientMailbox &&
          Option.isNone(unknownRecipientMailbox)
        ) {
          return yield* new CliUsageError({
            code: "receiving_update_empty",
            message:
              "Pass --endpoint, --clear-endpoint, --unknown-recipient-mailbox, or --clear-unknown-recipient-mailbox.",
          });
        }
        return request;
      }),
    call: (request) => Email.updateCatchAllConfig(request),
    failure: "Could not update receiving",
    preview: {
      data: (request) => ({ dryRun: true, action: "email.receiving.update", request }),
      render: (request) =>
        printFields([
          ["Dry run", "Would update catch-all receiving"],
          ...Object.entries(request).map(([key, value]): [string, string] => [
            key,
            value ?? "clear",
          ]),
        ]),
    },
    render: () => Console.log("Updated catch-all receiving."),
  },
).pipe(
  Command.withDescription(
    "Update catch-all routing atomically. Omitted destinations stay unchanged; mailbox routing applies when no webhook is configured",
  ),
  Command.withExamples([
    { command: "samva email receiving update $DOMAIN_ID --endpoint $ENDPOINT_ID" },
    {
      command:
        "samva email receiving update $DOMAIN_ID --clear-endpoint --unknown-recipient-mailbox $MAILBOX_ID --dry-run --json",
    },
    {
      command:
        "samva email receiving update $DOMAIN_ID --clear-endpoint --clear-unknown-recipient-mailbox",
    },
  ]),
);

export const receivingCommand = Command.make("receiving").pipe(
  Command.withDescription("Move a domain's inbound email to Samva and check what is left to do"),
  Command.withExamples([{ command: "samva email receiving status $DOMAIN_ID" }]),
  Command.withSubcommands([status, enable, update]),
);
