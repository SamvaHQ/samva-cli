import * as BunHttpServer from "@effect/platform-bun/BunHttpServer";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { SamvaCliError } from "../errors";
import { printJsonNow, writeOutput } from "../lib/output";
import { Json, JsonLines, Quiet } from "../lib/runtime";
import { untilInterrupted } from "../lib/until-interrupted";

const DEFAULT_PORT = 4747;
/** Loopback only: the server takes a key that is printed here, so no other machine may reach it. */
const HOSTNAME = "127.0.0.1";

interface Started {
  readonly url: string;
  readonly apiKey: string;
  readonly hostedAddress: string;
  readonly whatsAppNumber: string;
}

const startText = ({ url, apiKey, hostedAddress, whatsAppNumber }: Started) => `\
Local Samva server running at ${url}

  API key          ${apiKey}
  Email address    ${hostedAddress}
  WhatsApp number  ${whatsAppNumber}

Open ${url} in a browser to read what your code sends, answer it, and see its webhooks.

Point your code at it:

  import { createClient } from "samva";

  const samva = createClient({
    apiKey: "${apiKey}",
    baseUrl: "${url}",
  });

No email or WhatsApp messages reach recipients. Registered webhook URLs receive message text. Press Ctrl+C to stop and clear local data.
`;

const couldNotListen = (port: number) =>
  new SamvaCliError({
    message: `Could not listen on ${HOSTNAME}:${port}: the port is in use or not allowed. Choose another with samva dev --port ${port === DEFAULT_PORT ? DEFAULT_PORT + 1 : DEFAULT_PORT}, or let the system pick one with --port 0.`,
  });

/** Runs the server until Ctrl+C and calls `started` once it accepts requests. */
const serve = Effect.fnUntraced(function* (
  port: number,
  started: (started: Started) => Effect.Effect<void, SamvaCliError>,
) {
  // Loaded here so no other command pays for the API contract.
  const [{ DevServer }, { Identity }, { ServerUrl }] = yield* Effect.promise(() =>
    Promise.all([
      import("@samva/dev-server"),
      import("@samva/dev-server/identity"),
      import("@samva/dev-server/server-url"),
    ]),
  );
  const listener = BunHttpServer.layer({
    hostname: HOSTNAME,
    port,
    // An open event stream would otherwise hold Ctrl+C for as long as its page is open.
    gracefulShutdownTimeout: "1 second",
  });
  const refused: Layer.Layer<Layer.Success<typeof listener>, SamvaCliError> = Layer.unwrap(
    Effect.fail(couldNotListen(port)),
  );
  // Bun throws when it cannot listen, which the layer passes on as a defect.
  const server = DevServer.layer.pipe(Layer.provide(Layer.catchCause(listener, () => refused)));
  yield* untilInterrupted((interrupted) =>
    ServerUrl.Service.pipe(
      Effect.flatMap((url) =>
        started({
          url,
          apiKey: Identity.API_KEY,
          hostedAddress: Identity.HOSTED_ADDRESS,
          whatsAppNumber: Identity.WHATSAPP_NUMBER,
        }),
      ),
      Effect.andThen(interrupted),
      Effect.provide(server),
    ),
  );
});

export const devCommand = Command.make("dev", {
  port: Flag.Int("port").pipe(
    Flag.withSchema(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 65_535 }))),
    Flag.withDescription(`Port to listen on (default: ${DEFAULT_PORT}); 0 picks a free one`),
    Flag.withDefault(DEFAULT_PORT),
  ),
}).pipe(
  Command.withDescription(
    "Run a local Samva server to develop and test without an account. Set your client's baseUrl and apiKey to the values it prints. Test email and WhatsApp sends, mailboxes, contacts, and signed webhooks on localhost. The server never delivers email or WhatsApp messages to recipients. It sends message text to registered webhook URLs, including public URLs. Unsupported operations return 422 and name the operation. Open the URL in a browser for an inbox of what your code sent. State stays in memory. --json prints one start record. The server runs until Ctrl+C or SIGTERM.",
  ),
  Command.withExamples([
    { command: "samva dev", description: "Start on the default port and print a client snippet" },
    { command: "samva dev --port 5050", description: "Start on another port" },
    {
      command: "samva dev --port 0 --json",
      description: "Start on a free port and print its URL and key as one JSON line",
    },
  ]),
  Command.withHandler(
    Effect.fnUntraced(function* ({ port }) {
      const machine = (yield* Json) || (yield* JsonLines);
      const quiet = yield* Quiet;
      yield* serve(port, (started) =>
        quiet
          ? Effect.void
          : machine
            ? printJsonNow(started)
            : writeOutput(process.stdout, startText(started)),
      );
    }),
  ),
);
