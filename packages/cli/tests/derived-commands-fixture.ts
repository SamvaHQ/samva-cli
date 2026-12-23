import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, beforeEach, expect, it } from "@effect/vitest";
import { operationHints, type PublicOperation } from "@samva/contracts/surface/operations";
import { Arbitrary, Effect, Predicate, Result, Schema, SchemaAST } from "effect";

import { kebab } from "../src/lib/derive/flags";
import { operationCommandPath } from "../src/lib/derive/tree";
import { createTestServer } from "./support/http-server";
import { runCli } from "./support/run-cli";

interface Request {
  readonly method: string;
  readonly path: string;
  readonly query: URLSearchParams;
  readonly key: string | undefined;
  readonly idempotencyKey: string | undefined;
  readonly body: unknown;
}

export const contactGroup = {
  id: "cgrp_1234567890123456",
  organizationId: "org_1234567890123456",
  description: null,
  type: "static",
  criteria: null,
  color: null,
  icon: null,
  parentGroupId: null,
  contactCount: 0,
  lastCalculatedAt: null,
  isActive: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

export const deny = (status: number) => ({
  status,
  body: {
    _tag:
      status === 504
        ? "GatewayTimeoutError"
        : status === 403
          ? "ForbiddenError"
          : "UnauthorizedError",
    message: "Fixture response",
    ...(status === 504 ? { retryAfterSeconds: 1 } : {}),
  },
});

/** Arbitrary strings can hold lone surrogates, which no URL or JSON request can carry. */
const encodable = (value: unknown): boolean => {
  if (typeof value === "string") {
    try {
      encodeURIComponent(value);
      return true;
    } catch {
      return false;
    }
  }
  if (Array.isArray(value)) return value.every(encodable);
  if (Predicate.isObject(value)) return Object.values(value).every(encodable);
  return true;
};

const example = (schema: Schema.Top): unknown => {
  const codec = Schema.make<Schema.Codec<unknown>>(schema.ast);
  const samples = Effect.runSync(
    Arbitrary.sampleEffect(Arbitrary.schema(codec), { numRuns: 5, seed: 42 }),
  );
  const encode = Schema.encodeUnknownResult(codec, { onExcessProperty: "error" });
  for (const sample of samples) {
    const result = encode(sample);
    if (Result.isSuccess(result) && encodable(result.success)) return result.success;
  }
  throw new Error("No wire example satisfies the contract");
};

const payloadExample = (operation: PublicOperation): unknown => {
  if (operation.operationId === "analytics.exportData") {
    return { after: "2026-01-01T00:00:00.000Z", before: "2026-01-02T00:00:00.000Z" };
  }
  if (operation.operationId === "messages.validateEmail") {
    return {
      channel: "email",
      to: [{ email: "reader@example.com" }],
      from: { email: "sender@example.com" },
      email: { subject: "Hello", text: "Hello" },
    };
  }
  // Generated strings never name a time zone.
  if (operation.operationId === "answering.replaceHours") {
    return {
      expectedRevision: 0,
      hours: {
        timeZone: "Asia/Kolkata",
        ranges: [{ weekday: "monday", opens: "09:00", closes: "18:00" }],
      },
    };
  }
  const codec = operation.payload.get("application/json")?.schemas[0];
  return codec === undefined ? undefined : example(codec);
};

export const requestExample = (operation: PublicOperation) => {
  const params =
    operation.params === undefined
      ? undefined
      : operation.path.endsWith("/:splitId")
        ? { splitId: "split_fixture" }
        : example(operation.params);
  const pathArgs: Array<string> = [];
  const path = operation.path.replace(/:[A-Za-z0-9_]+/g, (segment) => {
    const key = segment.slice(1);
    if (!Predicate.isObject(params) || typeof params[key] !== "string") {
      throw new Error(`No positional example for ${operation.operationId}: ${key}`);
    }
    pathArgs.push(params[key]);
    return encodeURIComponent(params[key]);
  });
  const query: Array<readonly [string, string]> = [];
  const querySchema = operation.query;
  if (querySchema !== undefined && SchemaAST.isObjects(querySchema.ast)) {
    const required = querySchema.ast.propertySignatures.filter(
      ({ type }) => !SchemaAST.isOptional(type),
    );
    if (required.length > 0) {
      const wire = example(querySchema);
      for (const { name } of required) {
        if (
          typeof name !== "string" ||
          !Predicate.isObject(wire) ||
          typeof wire[name] !== "string"
        ) {
          throw new Error(`No query example for ${operation.operationId}: ${String(name)}`);
        }
        query.push([name, wire[name]]);
      }
    }
  }
  const data = JSON.stringify(payloadExample(operation));
  const { destructive } = operationHints(operation);
  const args = [
    ...operationCommandPath(operation),
    ...pathArgs,
    ...query.flatMap(([field, value]) => [`--${kebab(field)}`, value]),
    ...(operation.idempotent ? ["--idempotency-key", "test-request-key"] : []),
    ...(data === undefined ? [] : ["--data", data]),
    ...(destructive ? ["--yes"] : []),
    "--json",
  ];
  return {
    args,
    path,
    query,
    payload: data === undefined ? undefined : (JSON.parse(data) as unknown),
  };
};

export const makeDerivedCliFixture = () => {
  const state: {
    requests: Array<Request>;
    response: () => { status: number; body: unknown };
    apiUrl: string;
    configHome: string;
  } = { requests: [], response: () => deny(401), apiUrl: "", configHome: "" };

  const server = createTestServer(async (request, reply) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const url = new URL(request.url ?? "/", state.apiUrl);
    state.requests.push({
      method: request.method ?? "",
      path: url.pathname,
      query: url.searchParams,
      key: request.headers["x-api-key"]?.toString(),
      idempotencyKey: request.headers["idempotency-key"]?.toString(),
      body: body === "" ? undefined : (JSON.parse(body) as unknown),
    });
    const result = state.response();
    reply.writeHead(result.status, { "content-type": "application/json" });
    reply.end(JSON.stringify(result.body));
  });

  beforeAll(async () => {
    state.configHome = await mkdtemp(join(tmpdir(), "samva-derived-cli-"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("Missing fixture port");
    state.apiUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(state.configHome, { recursive: true, force: true });
  });

  beforeEach(() => {
    state.requests.length = 0;
    state.response = () => deny(401);
  });

  const invoke = (args: ReadonlyArray<string>, stdin?: string) =>
    runCli(args, {
      configHome: state.configHome,
      stdin,
      env: { SAMVA_API_URL: state.apiUrl, SAMVA_API_KEY: "samva_sk_derived_fixture" },
    });

  const registerOperations = (operations: readonly PublicOperation[]) => {
    it.each(operations.map((operation) => [operation.operationId, operation] as const))(
      "%s routes and encodes its declared input",
      async (_id, operation) => {
        const { args, path, query, payload } = requestExample(operation);
        if (operationHints(operation).readOnly === false) {
          const preview = await invoke([...args, "--dry-run"]);
          expect(preview.code, preview.stderr).toBe(0);
          expect(JSON.parse(preview.stdout)).toMatchObject({
            type: "result",
            command: operationCommandPath(operation).join("."),
            data: { dryRun: true, method: operation.method, path: operation.path },
          });
          expect(state.requests).toHaveLength(0);
        }
        const result = await invoke(args);
        expect(result.code, result.stderr).toBe(4);
        expect(JSON.parse(result.stderr)).toMatchObject({
          reason: "UnauthorizedError",
          status: 401,
        });
        expect(state.requests).toHaveLength(1);
        expect(state.requests[0]).toMatchObject({
          method: operation.method,
          path,
          key: "samva_sk_derived_fixture",
          idempotencyKey: operation.idempotent ? "test-request-key" : undefined,
          body: payload,
          query: new URLSearchParams(query.map(([field, value]) => [field, value])),
        });
      },
    );
  };

  return { state, invoke, registerOperations };
};
