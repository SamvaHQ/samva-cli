import { readFileSync } from "node:fs";

import { describe, expect, it } from "@effect/vitest";

const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");

describe("CLI README", () => {
  it("tags every Samva page link with its publication source", () => {
    const links = [...readme.matchAll(/\]\((https:\/\/samva\.dev[^)]*)\)/g)];
    expect(links.length).toBeGreaterThan(0);
    for (const [, href] of links) {
      const url = new URL(href!);
      expect(url.searchParams.get("utm_source")).toBe("readme");
      expect(url.searchParams.get("utm_medium")).toBe("cli");
      expect(url.hash).not.toContain("utm_");
    }
  });

  it("keeps each scheduled run and its retry key in one shell command", () => {
    const schedule = "samva campaigns runs create ";
    const examples = [...readme.matchAll(/^```sh\n([\s\S]*?)^```$/gm)]
      .map(([, block]) => block!.replaceAll(/\\\n\s*/g, " "))
      .filter((block) => block.includes(schedule));
    expect(examples.length).toBeGreaterThan(0);
    for (const block of examples) {
      for (const line of block.trim().split("\n")) {
        if (line.startsWith(schedule)) {
          expect(line).toMatch(/ --idempotency-key \S+/);
          expect(line).toMatch(/ --at \S+/);
        } else {
          expect(line).toMatch(/^(?:samva |#|$)/);
        }
      }
    }
  });
});
