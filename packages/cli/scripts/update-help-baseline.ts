/**
 * Recompute `tests/support/curated-help-baseline.json` from the command tree.
 *
 * The curated help guard pins each released command's `--help --json` envelope
 * by digest. Run this after a deliberate help change so the guard records the
 * new contract instead of being hand-edited.
 */

import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { BunServices } from "@effect/platform-bun";
import { Effect, Predicate } from "effect";
import * as CliOutput from "effect/cli/CliOutput";
import * as Command from "effect/cli/Command";
import { TestConsole } from "effect/testing";

import { cli } from "../src/cli";
import { Keyring } from "../src/config/credential-store";
import { helpDocJson } from "../src/lib/help-json";
import { resultEnvelope } from "../src/lib/output";
import { commandNameFromArgv } from "../src/lib/runtime";

const baselinePath = join(import.meta.dir, "..", "tests", "support", "curated-help-baseline.json");

const digest = (doc: unknown) =>
  createHash("sha256")
    .update(
      JSON.stringify(doc, (_key, value: unknown) =>
        Predicate.isObject(value) && !Array.isArray(value)
          ? Object.fromEntries(
              Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
            )
          : value,
      ),
    )
    .digest("hex");

const envelope = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const actual: Array<unknown> = [];
    yield* Command.runWith(cli, { version: "0.0.0" })([...args, "--help", "--json"]).pipe(
      Effect.provide(
        CliOutput.layer({
          ...CliOutput.defaultFormatter(),
          formatHelpDoc: (doc) => {
            actual.push(resultEnvelope(commandNameFromArgv(args), helpDocJson(doc, cli)));
            return "";
          },
        }),
      ),
    );
    const [doc] = actual;
    if (doc === undefined) throw new Error(`no help document for ${args.join(" ")}`);
    return doc;
  }).pipe(Effect.provide([BunServices.layer, Keyring.layer, TestConsole.layer]));

const existing = JSON.parse(await readFile(baselinePath, "utf8")) as Record<string, string>;
const updated: Record<string, string> = {};
for (const path of Object.keys(existing)) {
  updated[path] = digest(await Effect.runPromise(envelope(path.split(" "))));
}

await writeFile(baselinePath, `${JSON.stringify(updated, null, 2)}\n`);
console.log(`Updated ${Object.keys(updated).length} help digests in ${baselinePath}`);
