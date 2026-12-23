import * as Effect from "effect/Effect";

/**
 * Gives a command that runs until Ctrl+C the signal itself, so stopping it is a success. `runMain`
 * otherwise interrupts the command with exit 130.
 */
export const untilInterrupted = <A, E, R>(
  run: (interrupted: Effect.Effect<void>) => Effect.Effect<A, E, R>,
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const previous = process.rawListeners("SIGINT");
      for (const handler of previous) process.off("SIGINT", handler);
      return previous;
    }),
    () =>
      run(
        Effect.callback<void>((resume) => {
          const handler = () => resume(Effect.void);
          process.once("SIGINT", handler);
          return Effect.sync(() => process.off("SIGINT", handler));
        }),
      ),
    (previous) =>
      Effect.sync(() => {
        for (const handler of previous) process.on("SIGINT", handler);
      }),
  );
