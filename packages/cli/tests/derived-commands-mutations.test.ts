import { describe, expect, it } from "@effect/vitest";
import { operationHints } from "@samva/contracts/surface/operations";

import { derivedOperations } from "../src/lib/derive/tree";
import { makeDerivedCliFixture } from "./derived-commands-fixture";

const { state, invoke, registerOperations } = makeDerivedCliFixture();
describe("derived CLI request contracts", () => {
  registerOperations(derivedOperations.filter((operation) => !operationHints(operation).readOnly));

  it("asks the server to plan with --plan-only, apart from the local preview", async () => {
    const result = await invoke([
      "template-sections",
      "insert",
      "tsec_1234567890123456",
      "--project-id",
      "tproj_1234567890123456",
      "--template-id",
      "tmpl_1234567890123456",
      "--revision",
      "3",
      "--file",
      "templates/welcome/email.html",
      "--start",
      "3",
      "--end",
      "20",
      "--side",
      "after",
      "--plan-only",
      "--idempotency-key",
      "test-request-key",
      "--json",
    ]);

    expect(result.code, result.stderr).toBe(4);
    expect(state.requests).toMatchObject([
      {
        method: "POST",
        path: "/v1/template-sections/tsec_1234567890123456/insert",
        body: { side: "after", expectedRevision: "3", dryRun: true },
      },
    ]);
  });
});
