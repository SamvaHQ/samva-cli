import { readFileSync } from "node:fs";

import { BunServices } from "@effect/platform-bun";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import * as CliOutput from "effect/cli/CliOutput";
import * as Command from "effect/cli/Command";
import { TestConsole } from "effect/testing";

import { cli } from "../src/cli";
import { Keyring } from "../src/config/credential-store";
import { helpDocJson } from "../src/lib/help-json";

type HelpJson = ReturnType<typeof helpDocJson>;

const helpFor = (path: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const docs: Array<HelpJson> = [];
    yield* Command.runWith(cli, { version: "0.0.0" })([...path, "--help"]).pipe(
      Effect.provide(
        CliOutput.layer({
          ...CliOutput.defaultFormatter(),
          formatHelpDoc: (doc) => {
            docs.push(helpDocJson(doc, cli));
            return "";
          },
        }),
      ),
    );
    return docs[0]!;
  }).pipe(Effect.provide([BunServices.layer, Keyring.layer, TestConsole.layer]));

const guide = readFileSync(new URL("../AGENTS.md", import.meta.url), "utf8");

const commandWord = /^[a-z][a-z0-9-]*$/;

// The guide ships in the npm package and customers' agents read it offline; a flag it names that
// the command no longer accepts sends them to a usage error.
describe("the bundled AGENTS.md", () => {
  it.effect("names only flags the named commands accept", () =>
    Effect.gen(function* () {
      const cache = new Map<string, HelpJson>();
      const help = (path: ReadonlyArray<string>) =>
        Effect.gen(function* () {
          const key = path.join(" ");
          const cached = cache.get(key);
          if (cached !== undefined) return cached;
          const doc = yield* helpFor(path);
          cache.set(key, doc);
          return doc;
        });
      // The longest run of `words` that names subcommands below `base`, or undefined when even the
      // first word is not one.
      const resolve = (base: ReadonlyArray<string>, words: ReadonlyArray<string>) =>
        Effect.gen(function* () {
          const path = [...base];
          let doc = yield* help(path);
          for (const word of words) {
            if (!commandWord.test(word)) break;
            if (!doc.subcommands.some((command) => command.name === word)) break;
            path.push(word);
            doc = yield* help(path);
          }
          return path.length > base.length ? { path, doc } : undefined;
        });
      const accepts = (doc: HelpJson, flag: string) =>
        [...doc.flags, ...doc.globalFlags].some(
          (entry) =>
            flag === `--${entry.name}` ||
            (entry.type === "boolean" && flag === `--no-${entry.name}`),
        );

      // A span that starts with `samva` names a command from the root. A span that starts with
      // another word names a command relative to a group the guide named earlier (`actions list`
      // under `samva mailboxes`) or from the root (`email send`); every reading counts. A span that
      // starts with a flag belongs to a command named earlier in the same paragraph or to a child
      // of a group named there ("removal requires `--yes`" under `samva topics`). Spans that name
      // no command (`bunx --bun …`) are other programs and are skipped. The guard is lenient about
      // which nearby command a flag belongs to and strict that some command there accepts it.
      type Named = { readonly path: ReadonlyArray<string>; readonly doc: HelpJson };
      const children = (named: Named) =>
        Effect.forEach(named.doc.subcommands, (command) =>
          help([...named.path, command.name]).pipe(
            Effect.map((doc): Named => ({ path: [...named.path, command.name], doc })),
          ),
        );
      const groups = new Map<string, ReadonlyArray<string>>([["", []]]);
      let paragraph: Array<Named> = [];
      const unknown: Array<string> = [];
      const checkedFlags: Array<string> = [];
      for (const [index, text] of guide.split("\n").entries()) {
        if (text.trim() === "" || text.startsWith("#")) paragraph = [];
        for (const [, span] of text.matchAll(/`([^`]+)`/g)) {
          const tokens = span!.trim().split(/\s+/);
          const flags = tokens
            .filter((token) => /^--[a-z]/.test(token))
            .map((token) => token.replace(/[=[\]].*$/, ""));
          let candidates: Array<Named>;
          if (tokens[0]!.startsWith("--")) {
            candidates = [...paragraph];
            for (const named of paragraph) candidates.push(...(yield* children(named)));
          } else {
            const absolute = tokens[0] === "samva";
            const words = absolute ? tokens.slice(1) : tokens;
            candidates = [];
            for (const base of absolute ? [[]] : groups.values()) {
              const found = yield* resolve(base, words);
              if (found !== undefined) candidates.push(found);
            }
            if (candidates.length === 0) continue;
            for (const found of candidates) {
              const group = found.doc.subcommands.length > 0 ? found.path : found.path.slice(0, -1);
              groups.set(group.join(" "), group);
            }
            paragraph.push(...candidates);
          }
          if (candidates.length === 0) continue;
          for (const flag of flags) {
            checkedFlags.push(flag);
            if (!candidates.some(({ doc }) => accepts(doc, flag)))
              unknown.push(
                `AGENTS.md:${index + 1} ${flag} (near samva ${candidates.at(-1)!.path.join(" ")})`,
              );
          }
        }
      }
      // A floor that proves the scan reads the guide's spans; the guide keeps only cross-command
      // contract, so it names few flags.
      expect(checkedFlags.length).toBeGreaterThan(10);
      expect(unknown).toEqual([]);
    }),
  );
});
