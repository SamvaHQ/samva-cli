import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { pathToFileURL } from "node:url";

// The browser-driving half of `samva templates snapshot`. A `Launcher` turns a rendered page into
// PNGs; `takeSnapshots` plans the viewport and color-scheme grid and asks each launcher in turn,
// so the unit tests inject one and need no browser.

export const VIEWPORTS = {
  desktop: { width: 1280, height: 800, isMobile: false, deviceScaleFactor: 1 },
  mobile: { width: 390, height: 844, isMobile: true, deviceScaleFactor: 2 },
} as const;
export const SCHEMES = ["light", "dark"] as const;

export type ViewportName = keyof typeof VIEWPORTS;
export type SchemeName = (typeof SCHEMES)[number];

/** One screenshot: the page on disk, the window it renders in, and where the PNG goes. */
export interface ShotRequest {
  readonly htmlPath: string;
  readonly viewport: ViewportName;
  readonly width: number;
  readonly height: number;
  readonly isMobile: boolean;
  readonly deviceScaleFactor: number;
  readonly scheme: SchemeName;
  readonly outFile: string;
}

type LauncherResult =
  | { readonly status: "done" }
  | { readonly status: "unavailable"; readonly reason: string };

export interface Launcher {
  readonly name: string;
  /** Capture every request as a full-page PNG, or report why this launcher cannot run. */
  readonly capture: (requests: readonly ShotRequest[]) => Promise<LauncherResult>;
}

export const BROWSER_REMEDY =
  "Install a browser to screenshot with: add `playwright` to this project (`npm install --save-dev playwright && npx playwright install chromium`), or install Google Chrome or Chromium and set SAMVA_CHROME to its executable path if it is not in the usual location.";

export const snapshotFileName = (
  template: string,
  fixture: string,
  viewport: ViewportName,
  scheme: SchemeName,
): string => `${template}-${fixture}-${viewport}-${scheme}.png`;

interface SnapshotFile {
  readonly viewport: ViewportName;
  readonly scheme: SchemeName;
  readonly width: number;
  readonly path: string;
}

export interface SnapshotInput {
  readonly html: string;
  readonly template: string;
  readonly fixture: string;
  readonly outDir: string;
  readonly viewports: readonly ViewportName[];
  readonly schemes: readonly SchemeName[];
  readonly launchers: readonly Launcher[];
}

export type SnapshotResult =
  | { readonly ok: true; readonly browser: string; readonly files: readonly SnapshotFile[] }
  | { readonly ok: false; readonly reasons: readonly string[] };

/** Write the page, then let the first launcher that can run capture the whole grid. */
export const takeSnapshots = async (input: SnapshotInput): Promise<SnapshotResult> => {
  await mkdir(input.outDir, { recursive: true });
  const scratch = await mkdtemp(join(tmpdir(), "samva-snapshot-"));
  const htmlPath = join(scratch, "page.html");
  await writeFile(htmlPath, input.html);
  const requests = input.viewports.flatMap((viewport) =>
    input.schemes.map((scheme): ShotRequest => ({
      htmlPath,
      viewport,
      ...VIEWPORTS[viewport],
      scheme,
      outFile: join(
        input.outDir,
        snapshotFileName(input.template, input.fixture, viewport, scheme),
      ),
    })),
  );
  const reasons: string[] = [];
  // oxlint-disable-next-line samva/no-try-catch-or-throw -- Adapter boundary: the scratch page is removed whether or not a launcher throws.
  try {
    for (const launcher of input.launchers) {
      // oxlint-disable-next-line no-await-in-loop -- Launchers are tried in order until one runs.
      const outcome = await launcher.capture(requests);
      if (outcome.status === "done")
        return {
          ok: true,
          browser: launcher.name,
          files: requests.map(({ viewport, scheme, width, outFile }) => ({
            viewport,
            scheme,
            width,
            path: outFile,
          })),
        };
      reasons.push(`${launcher.name}: ${outcome.reason}`);
    }
    return { ok: false, reasons };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
};

// ── Chrome or Chromium binary ────────────────────────────────────────────────

const CHROME_PATHS = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/snap/bin/chromium",
];
const CHROME_COMMANDS = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"];

/** `SAMVA_CHROME`, else the first browser found at the usual locations. */
export const findChrome = (
  env: Readonly<Record<string, string | undefined>>,
  which: (command: string) => string | null = (command) => Bun.which(command),
  exists: (path: string) => boolean = existsSync,
): string | undefined => {
  const override = env["SAMVA_CHROME"];
  if (override !== undefined && override !== "") return override;
  return (
    CHROME_PATHS.find((path) => exists(path)) ??
    CHROME_COMMANDS.map((command) => which(command)).find((path) => path !== null) ??
    undefined
  );
};

interface DevToolsMessage {
  readonly id?: number;
  readonly method?: string;
  readonly params?: { readonly name?: string; readonly loaderId?: string };
  readonly error?: { readonly message: string };
  readonly result?: {
    readonly targetId?: string;
    readonly sessionId?: string;
    readonly loaderId?: string;
    readonly errorText?: string;
    readonly cssContentSize?: { readonly height: number };
    readonly data?: string;
  };
}

async function* devToolsMessages(output: Readable): AsyncGenerator<DevToolsMessage> {
  let pending = "";
  output.setEncoding("utf8");
  for await (const chunk of output) {
    // Chrome terminates each message with a NUL. One message can span multiple reads.
    const messages = (pending + String(chunk)).split("\0");
    pending = messages.pop() ?? "";
    for (const message of messages) yield JSON.parse(message);
  }
}

const CHROME_TIMEOUT_MS = 30_000;

const captureWithChrome = async (
  binary: string,
  profile: string,
  request: ShotRequest,
): Promise<{ readonly png: Buffer } | { readonly reason: string }> => {
  const child = spawn(
    binary,
    [
      "--headless=new",
      "--disable-gpu",
      "--hide-scrollbars",
      "--disable-background-networking",
      "--disable-component-update",
      "--no-first-run",
      "--no-default-browser-check",
      `--user-data-dir=${profile}`,
      "--remote-debugging-pipe",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] },
  );
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  let failure: string | undefined;
  child.on("error", (error) => {
    failure = error.message;
  });
  let stderr = "";
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-2000);
  });
  const timeout = setTimeout(() => {
    failure = `Chrome did not finish within ${CHROME_TIMEOUT_MS / 1000}s`;
    child.kill("SIGKILL");
  }, CHROME_TIMEOUT_MS);

  // oxlint-disable samva/no-try-catch-or-throw, samva/no-error-constructor -- A browser failure is converted to launcher unavailability at the subprocess boundary.
  try {
    const input = child.stdio[3];
    const output = child.stdio[4];
    if (!(input instanceof Writable) || !(output instanceof Readable)) {
      throw new Error("Chrome's DevTools pipe is unavailable");
    }
    input.on("error", () => {
      // The write callback reports command failures. Keep a pipe error from escaping the adapter.
    });
    const messages = devToolsMessages(output);
    let nextId = 0;
    let sessionId: string | undefined;
    const loaded = new Set<string>();
    const receive = async (matches: (message: DevToolsMessage) => boolean) => {
      while (true) {
        // oxlint-disable-next-line no-await-in-loop -- Read the ordered DevTools stream until the matching message arrives.
        const next = await messages.next();
        if (next.done) throw new Error("Chrome closed its DevTools pipe");
        const message = next.value;
        if (
          message.method === "Page.lifecycleEvent" &&
          message.params?.name === "load" &&
          message.params.loaderId !== undefined
        ) {
          loaded.add(message.params.loaderId);
        }
        if (matches(message)) return message;
      }
    };
    const send = async (method: string, params?: Readonly<Record<string, unknown>>) => {
      const id = ++nextId;
      const command = JSON.stringify({ id, method, params, sessionId });
      await new Promise<void>((resolve, reject) => {
        input.write(`${command}\0`, (error) => (error ? reject(error) : resolve()));
      });
      const response = await receive((message) => message.id === id);
      if (response.error !== undefined) throw new Error(`${method}: ${response.error.message}`);
      return response.result;
    };

    const target = await send("Target.createTarget", { url: "about:blank" });
    const attached = await send("Target.attachToTarget", {
      targetId: target?.targetId,
      flatten: true,
    });
    sessionId = attached?.sessionId;
    if (sessionId === undefined) throw new Error("Chrome did not attach to the snapshot page");
    await send("Emulation.setDeviceMetricsOverride", {
      width: request.width,
      height: request.height,
      deviceScaleFactor: request.deviceScaleFactor,
      mobile: request.isMobile,
    });
    await send("Emulation.setTouchEmulationEnabled", { enabled: request.isMobile });
    await send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: request.scheme }],
    });
    await send("Page.enable");
    await send("Page.setLifecycleEventsEnabled", { enabled: true });
    const navigation = await send("Page.navigate", { url: pathToFileURL(request.htmlPath).href });
    const loaderId = navigation?.loaderId;
    if (navigation?.errorText !== undefined || loaderId === undefined) {
      throw new Error(navigation?.errorText ?? "Chrome did not navigate to the snapshot page");
    }
    if (!loaded.has(loaderId)) await receive(() => loaded.has(loaderId));
    await send("Runtime.evaluate", { expression: "document.fonts.ready", awaitPromise: true });
    const layout = await send("Page.getLayoutMetrics");
    const contentHeight = layout?.cssContentSize?.height;
    if (contentHeight === undefined || !Number.isFinite(contentHeight)) {
      throw new Error("Chrome did not return the snapshot page height");
    }
    // Capture below the fold without resizing the viewport and changing its CSS media queries.
    const shot = await send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: true,
      clip: {
        x: 0,
        y: 0,
        width: request.width,
        height: Math.max(request.height, Math.ceil(contentHeight)),
        // Keep the PNG at the preset's CSS width even when the emulated screen has a higher DPR.
        scale: 1 / request.deviceScaleFactor,
      },
    });
    if (!shot?.data) throw new Error("Chrome did not return a screenshot");
    return { png: Buffer.from(shot.data, "base64") };
  } catch (error) {
    const detail = stderr.trim().split("\n").slice(-3).join(" ");
    const reason = failure ?? (error instanceof Error ? error.message : String(error));
    return { reason: detail ? `${reason} (${detail})` : reason };
  } finally {
    child.kill();
    await closed;
    clearTimeout(timeout);
  }
  // oxlint-enable samva/no-try-catch-or-throw, samva/no-error-constructor
};

/** Drives a system Chrome or Chromium through its private DevTools pipe. */
export const chromeLauncher = (binary: string | undefined): Launcher => ({
  name: "Chrome",
  capture: async (requests) => {
    if (binary === undefined)
      return {
        status: "unavailable",
        reason: "no Chrome or Chromium found in the usual locations and SAMVA_CHROME is not set",
      };
    const profile = await mkdtemp(join(tmpdir(), "samva-chrome-"));
    // oxlint-disable-next-line samva/no-try-catch-or-throw -- Adapter boundary: always release the temporary profile.
    try {
      for (const request of requests) {
        // oxlint-disable-next-line no-await-in-loop -- Chrome instances share this profile and must run in sequence.
        const shot = await captureWithChrome(binary, profile, request);
        if ("reason" in shot) return { status: "unavailable", reason: `${binary}: ${shot.reason}` };
        // oxlint-disable-next-line no-await-in-loop -- Publish only after Chrome returns the complete PNG.
        await writeFile(request.outFile, shot.png);
      }
      return { status: "done" };
    } finally {
      await rm(profile, { recursive: true, force: true });
    }
  },
});

// ── Playwright from the project ──────────────────────────────────────────────

/**
 * Runs under Node.js in the project, so `playwright` or `playwright-core` resolves from the
 * project's own install. Prints `{ status }` as JSON.
 */
const PLAYWRIGHT_SCRIPT = `
const options = JSON.parse(process.env.SAMVA_TOOLCHAIN_INPUT);
const load = async () => {
  for (const name of ["playwright", "playwright-core"]) {
    try { return await import(name); } catch {}
  }
  return undefined;
};
const done = (value) => process.stdout.write(JSON.stringify(value));
const playwright = await load();
if (playwright === undefined) {
  done({ status: "unavailable", reason: "neither playwright nor playwright-core is installed in this project" });
} else {
  const chromium = playwright.chromium ?? playwright.default?.chromium;
  let browser;
  let failure = "";
  for (const launch of [{}, { channel: "chrome" }]) {
    try { browser = await chromium.launch(launch); break; } catch (error) { failure = String(error?.message ?? error).split("\\n")[0]; }
  }
  if (browser === undefined) {
    done({ status: "unavailable", reason: "playwright could not launch a browser (" + failure + ")" });
  } else {
    try {
      for (const request of options.requests) {
        const context = await browser.newContext({
          viewport: { width: request.width, height: request.height },
          colorScheme: request.scheme,
          isMobile: request.isMobile,
          hasTouch: request.isMobile,
          deviceScaleFactor: request.deviceScaleFactor,
        });
        const page = await context.newPage();
        await page.goto(options.urls[request.htmlPath]);
        await page.screenshot({ path: request.outFile, fullPage: true, scale: "css" });
        await context.close();
      }
      done({ status: "done" });
    } finally {
      await browser.close();
    }
  }
}
`;

/** Drives the `playwright` (or `playwright-core`) the project installs, through a Node.js subprocess. */
const playwrightLauncher = (): Launcher => ({
  name: "Playwright",
  capture: async (requests) => {
    const urls = Object.fromEntries(
      [...new Set(requests.map((request) => request.htmlPath))].map((path) => [
        path,
        pathToFileURL(path).href,
      ]),
    );
    const child = Bun.spawn(["node", "--input-type=module", "--eval", PLAYWRIGHT_SCRIPT], {
      cwd: process.cwd(),
      env: { ...Bun.env, SAMVA_TOOLCHAIN_INPUT: JSON.stringify({ requests, urls }) },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (code !== 0)
      return {
        status: "unavailable",
        reason: stderr.trim().split("\n").slice(-3).join(" ") || `node exited ${code}`,
      };
    return JSON.parse(stdout) as LauncherResult;
  },
});

/** The launchers `samva templates snapshot` tries, in order. */
export const defaultLaunchers = (env: Readonly<Record<string, string | undefined>>): Launcher[] => [
  playwrightLauncher(),
  chromeLauncher(findChrome(env)),
];
