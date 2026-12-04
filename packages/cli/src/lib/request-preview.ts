import { Console, Effect } from "effect";

export const printRequestPreview = (
  method: string,
  path: string,
  payload?: unknown,
  note?: string,
) =>
  Effect.gen(function* () {
    yield* Console.log(`Dry run: ${method} ${path}`);
    if (payload !== undefined) yield* Console.log(JSON.stringify(payload, null, 2));
    if (note !== undefined) yield* Console.log(note);
  });
