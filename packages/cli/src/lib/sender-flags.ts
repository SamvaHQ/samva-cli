import * as Flag from "effect/cli/Flag";

/** The explicit sender flags every command that names one shares. */
export const fromFlag = Flag.String("from").pipe(
  Flag.withDescription(
    "Sender address: a verified sender or any address on a verified domain. Omitted, the send uses the default sender, else the only verified sender, else fails with FromAddressRequiredError (422) listing verifiedDomains and addresses",
  ),
  Flag.optional,
);
export const fromNameFlag = Flag.String("from-name").pipe(
  Flag.withDescription("Sender display name; applies with --from"),
  Flag.optional,
);
