import { writeFile } from "node:fs/promises";
import { join } from "node:path";

/** A subprocess that speaks the Chrome DevTools pipe protocol for snapshot tests. */
export const fakeChrome = async (
  dir: string,
  options: { readonly screenshot?: boolean; readonly assetLog?: string } = {},
) => {
  const executable = join(dir, "chrome");
  const commands = join(dir, "commands.jsonl");
  await writeFile(
    executable,
    String.raw`#!/usr/bin/env node
const fs = require("node:fs");
const assetLog = ${JSON.stringify(options.assetLog)};
const input = fs.createReadStream(null, { fd: 3, encoding: "utf8" });
const send = (message) => fs.writeSync(4, JSON.stringify(message) + "\0");
let pending = "";
input.on("data", (chunk) => {
  const messages = (pending + chunk).split("\0");
  pending = messages.pop();
  for (const message of messages) {
    const { id, method, params } = JSON.parse(message);
    fs.appendFileSync(${JSON.stringify(commands)}, JSON.stringify({ method, params }) + "\n");
    const results = {
      "Target.createTarget": { targetId: "page" },
      "Target.attachToTarget": { sessionId: "session" },
      "Page.navigate": { loaderId: "document" },
      "Page.getLayoutMetrics": { cssContentSize: { height: 2400.2 } },
      "Page.captureScreenshot": ${options.screenshot === false ? "{}" : '{ data: "cG5n" }'},
    };
    if (method === "Page.navigate") {
      if (assetLog !== undefined) {
        const page = fs.readFileSync(new URL(params.url), "utf8");
        const asset = /<img src="([^"]*)"/.exec(page)?.[1];
        fs.writeFileSync(assetLog, asset && fs.existsSync(asset) ? "present" : "missing:" + asset);
      }
      send({ method: "Page.lifecycleEvent", params: { name: "load", loaderId: "document" } });
    }
    send({ id, result: results[method] ?? {} });
  }
});
`,
    { mode: 0o755 },
  );
  return { executable, commands };
};
