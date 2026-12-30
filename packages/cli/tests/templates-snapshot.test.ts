import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "@effect/vitest";

import {
  chromeLauncher,
  findChrome,
  type Launcher,
  type ShotRequest,
  snapshotFileName,
  takeSnapshots,
} from "../src/commands/templates/snapshot-browser";
import {
  toolchainFailure,
  toolchainSkew,
  TOOLCHAIN_INSTALL,
} from "../src/commands/templates/toolchain";
import { AUTHORING_MINOR } from "../src/lib/authoring-release";
import { fakeChrome } from "./support/fake-snapshot-chrome";

// Keep the subprocess entry in the test's import graph for affected-test selection.
void (() => import("./support/snapshot-browser-probe"));

const dirs: string[] = [];
const scratch = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), "samva-snapshot-test-"));
  dirs.push(dir);
  return dir;
};
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("takeSnapshots", () => {
  it("plans the viewport and scheme grid and names each file", async () => {
    const seen: ShotRequest[] = [];
    const launcher: Launcher = {
      name: "Fake",
      capture: async (requests) => {
        seen.push(...requests);
        for (const request of requests) await writeFile(request.outFile, "png");
        return { status: "done" };
      },
    };
    const outDir = await scratch();
    const result = await takeSnapshots({
      html: "<html></html>",
      template: "welcome",
      fixture: "no-tracking",
      outDir,
      viewports: ["desktop", "mobile"],
      schemes: ["light", "dark"],
      launchers: [launcher],
    });
    expect(result).toMatchObject({ ok: true, browser: "Fake" });
    expect(
      seen.map(({ viewport, width, scheme, isMobile, deviceScaleFactor }) => [
        viewport,
        width,
        scheme,
        isMobile,
        deviceScaleFactor,
      ]),
    ).toEqual([
      ["desktop", 1280, "light", false, 1],
      ["desktop", 1280, "dark", false, 1],
      ["mobile", 390, "light", true, 2],
      ["mobile", 390, "dark", true, 2],
    ]);
    expect(snapshotFileName("welcome", "no-tracking", "mobile", "dark")).toBe(
      "welcome-no-tracking-mobile-dark.png",
    );
    expect(await readFile(join(outDir, "welcome-no-tracking-mobile-dark.png"), "utf8")).toBe("png");
  });

  it("falls through unavailable launchers and names every reason when none runs", async () => {
    const unavailable = (name: string): Launcher => ({
      name,
      capture: async () => ({ status: "unavailable", reason: `${name} missing` }),
    });
    const outDir = await scratch();
    const input = {
      html: "<html></html>",
      template: "welcome",
      fixture: "default",
      outDir,
      viewports: ["desktop"] as const,
      schemes: ["light"] as const,
    };
    expect(
      await takeSnapshots({
        ...input,
        launchers: [unavailable("Playwright"), unavailable("Chrome")],
      }),
    ).toEqual({ ok: false, reasons: ["Playwright: Playwright missing", "Chrome: Chrome missing"] });
    const second: Launcher = { name: "Chrome", capture: async () => ({ status: "done" }) };
    expect(
      await takeSnapshots({ ...input, launchers: [unavailable("Playwright"), second] }),
    ).toMatchObject({ ok: true, browser: "Chrome" });
  });
});

describe("Chrome launcher", () => {
  it("sets the layout width and scheme before navigation and captures the full height", async () => {
    const outDir = await scratch();
    const { executable, commands } = await fakeChrome(outDir);
    const htmlPath = join(outDir, "page.html");
    const requests: ShotRequest[] = [
      {
        htmlPath,
        viewport: "mobile",
        width: 390,
        height: 844,
        isMobile: true,
        deviceScaleFactor: 2,
        scheme: "dark",
        outFile: join(outDir, "dark.png"),
      },
      {
        htmlPath,
        viewport: "desktop",
        width: 1280,
        height: 800,
        isMobile: false,
        deviceScaleFactor: 1,
        scheme: "light",
        outFile: join(outDir, "light.png"),
      },
    ];
    expect(await chromeLauncher(executable).capture(requests)).toEqual({ status: "done" });
    const calls = (await readFile(commands, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(
      calls.filter(({ method }) =>
        [
          "Emulation.setDeviceMetricsOverride",
          "Emulation.setTouchEmulationEnabled",
          "Emulation.setEmulatedMedia",
          "Page.navigate",
          "Page.captureScreenshot",
        ].includes(method),
      ),
    ).toEqual(
      requests.flatMap(({ width, height, scheme, isMobile, deviceScaleFactor }) => [
        {
          method: "Emulation.setDeviceMetricsOverride",
          params: { width, height, deviceScaleFactor, mobile: isMobile },
        },
        { method: "Emulation.setTouchEmulationEnabled", params: { enabled: isMobile } },
        {
          method: "Emulation.setEmulatedMedia",
          params: { features: [{ name: "prefers-color-scheme", value: scheme }] },
        },
        { method: "Page.navigate", params: { url: expect.stringMatching(/^file:/) } },
        {
          method: "Page.captureScreenshot",
          params: {
            format: "png",
            captureBeyondViewport: true,
            clip: { x: 0, y: 0, width, height: 2401, scale: 1 / deviceScaleFactor },
          },
        },
      ]),
    );
    expect(await readFile(join(outDir, "dark.png"), "utf8")).toBe("png");
  });

  it("keeps the previous image when Chrome does not return a screenshot", async () => {
    const outDir = await scratch();
    const { executable } = await fakeChrome(outDir, { screenshot: false });
    const outFile = join(outDir, "shot.png");
    await writeFile(outFile, "previous");
    expect(
      await chromeLauncher(executable).capture([
        {
          htmlPath: join(outDir, "page.html"),
          viewport: "desktop",
          width: 1280,
          height: 800,
          isMobile: false,
          deviceScaleFactor: 1,
          scheme: "light",
          outFile,
        },
      ]),
    ).toMatchObject({
      status: "unavailable",
      reason: expect.stringContaining("did not return a screenshot"),
    });
    expect(await readFile(outFile, "utf8")).toBe("previous");
  });

  it("reports itself unavailable without a binary", async () => {
    expect(await chromeLauncher(undefined).capture([])).toMatchObject({ status: "unavailable" });
  });

  it("finds SAMVA_CHROME before the usual locations", () => {
    expect(
      findChrome(
        { SAMVA_CHROME: "/custom/chrome" },
        () => null,
        () => true,
      ),
    ).toBe("/custom/chrome");
    expect(
      findChrome(
        {},
        () => null,
        () => false,
      ),
    ).toBeUndefined();
    expect(
      findChrome(
        {},
        (command) => (command === "chromium" ? "/usr/bin/chromium" : null),
        () => false,
      ),
    ).toBe("/usr/bin/chromium");
  });
});

// The regular CLI suite has no browser prerequisite. Enable this with system Chrome and the
// e2e workspace's Playwright Chromium installed.
it.skipIf(process.env["SAMVA_SNAPSHOT_BROWSER_TEST"] !== "1")(
  "lays out the page at the phone width in both real launchers",
  async () => {
    const { stdout, stderr } = await promisify(execFile)(
      "bun",
      [
        "run",
        "--no-env-file",
        fileURLToPath(new URL("./support/snapshot-browser-probe.ts", import.meta.url)),
        await scratch(),
      ],
      { cwd: fileURLToPath(new URL("../../../apps/e2e", import.meta.url)), timeout: 55_000 },
    );
    const screenshots = [
      { innerWidth: 390, clientWidth: 390, scrollWidth: 390, dpr: 2, touch: true, dark: false },
      { innerWidth: 390, clientWidth: 390, scrollWidth: 390, dpr: 2, touch: true, dark: true },
    ].map((measurements) => ({
      ...measurements,
      zoomedWidth: 780,
      pngWidth: 390,
      pngHeight: 1800,
    }));
    expect(JSON.parse(stdout), stderr).toEqual({ Playwright: screenshots, Chrome: screenshots });
  },
  60_000,
);

describe("toolchainFailure", () => {
  it("names the install command when the project lacks the toolchain", () => {
    const message = toolchainFailure(
      "Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@samva/vite' imported from /x",
      "Could not render welcome",
    );
    expect(message).toContain("@samva/vite is not installed");
    expect(message).toContain(TOOLCHAIN_INSTALL);
    expect(
      toolchainFailure("Error: `vite` is required for the template dev server.", "Could not start"),
    ).toContain("vite is not installed");
    expect(toolchainFailure("boom", "Could not render")).toBe("Could not render: boom");
  });
});

describe("toolchainSkew", () => {
  const action = "Could not build templates";

  it("accepts a project on the release line the CLI drives, or one that lacks the packages", () => {
    expect(
      toolchainSkew(
        { "@samva/markup": `${AUTHORING_MINOR}.0`, "@samva/vite": `${AUTHORING_MINOR}.99` },
        action,
      ),
    ).toBeUndefined();
    expect(toolchainSkew({}, action)).toBeUndefined();
  });

  it("tells a project on an older line to update its packages", () => {
    const message = toolchainSkew({ "@samva/markup": "0.1.0", "@samva/vite": "0.1.0" }, action);
    expect(message).toContain("this project has @samva/markup 0.1.0");
    expect(message).toContain(`this CLI drives ${AUTHORING_MINOR}.x`);
    expect(message).toContain(
      `npm install --save-dev @samva/markup@~${AUTHORING_MINOR}.0 @samva/vite@~${AUTHORING_MINOR}.0 vite@8`,
    );
  });

  it("tells a project on a newer line to update the CLI", () => {
    const message = toolchainSkew({ "@samva/vite": "0.999.0" }, action);
    expect(message).toContain("this project has @samva/vite 0.999.0");
    expect(message).toContain("npm install -g @samva/cli@latest");
  });
});
