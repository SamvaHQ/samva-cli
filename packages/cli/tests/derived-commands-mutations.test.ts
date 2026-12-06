import { describe } from "@effect/vitest";
import { operationHints } from "@samva/contracts/surface/operations";

import { derivedOperations } from "../src/lib/derive/tree";
import { makeDerivedCliFixture } from "./derived-commands-fixture";

const { registerOperations } = makeDerivedCliFixture();
describe("derived CLI request contracts", () => {
  registerOperations(derivedOperations.filter((operation) => !operationHints(operation).readOnly));
});
