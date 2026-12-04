import { isMailOrganizationSlug } from "@samva/core/mailboxes/link";
import { Effect, FileSystem, Path } from "effect";

import { CliConfigError } from "../errors";

export const readFolderOrg = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let directory = process.cwd();
  for (;;) {
    const pin = path.join(directory, ".samva", "org");
    const raw = yield* fs.readFileString(pin).pipe(
      Effect.catchReason("PlatformError", "NotFound", () => Effect.undefined),
      Effect.mapError(
        (error) =>
          new CliConfigError({
            code: "unreadable_folder_org",
            message: `Could not read the organization pin at ${pin}. ${error.message}`,
          }),
      ),
    );
    if (raw !== undefined) {
      const slug = raw.trim();
      if (isMailOrganizationSlug(slug)) return slug;
      return yield* new CliConfigError({
        code: "invalid_folder_org",
        message: `Expected an organization slug in ${pin}. Run \`samva org use <slug> --here\` in ${directory} to replace it.`,
      });
    }
    const parent = path.dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
});

export const writeFolderOrg = Effect.fnUntraced(function* (slug: string | undefined) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(process.cwd(), ".samva");
  const pin = path.join(directory, "org");
  if (slug === undefined) {
    yield* fs.remove(pin, { force: true });
  } else {
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* fs.makeDirectory(directory, { recursive: true });
        const temporary = yield* fs.makeTempFileScoped({ directory, prefix: "org-" });
        yield* fs.writeFileString(temporary, `${slug}\n`);
        yield* fs.rename(temporary, pin);
      }),
    );
  }
  return pin;
});
