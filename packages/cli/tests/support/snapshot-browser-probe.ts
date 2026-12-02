import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { defaultLaunchers, takeSnapshots } from "../../src/commands/templates/snapshot-browser";

const outDir = process.argv[2] ?? process.cwd();
const measurements: unknown[] = [];
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: (request) => {
    const report = new URL(request.url).searchParams.get("report");
    if (report === null) return new Response(null, { status: 404 });
    measurements.push(JSON.parse(report));
    return new Response(null, { status: 204 });
  },
});

try {
  // Email documents include a viewport meta tag. The probe reports CSS layout metrics from the
  // loaded page through an image request, which the browser waits for before the page load event.
  const html = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
<style>body { margin: 0; min-height: 1800px }</style>
<body><script>
const layout = {
  innerWidth,
  clientWidth: document.documentElement.clientWidth,
  scrollWidth: document.documentElement.scrollWidth,
  dpr: devicePixelRatio,
  touch: navigator.maxTouchPoints > 0,
  dark: matchMedia("(prefers-color-scheme: dark)").matches,
};
const viewport = document.querySelector('meta[name="viewport"]');
const initial = viewport.content;
// A narrow desktop window ignores the mobile viewport's initial scale.
viewport.content = "width=device-width, initial-scale=0.5";
layout.zoomedWidth = document.documentElement.clientWidth;
viewport.content = initial;
const probe = document.createElement("img");
probe.style.position = "absolute";
probe.src = ${JSON.stringify(server.url.href + "?report=")} + encodeURIComponent(JSON.stringify(layout));
document.body.append(probe);
</script></body>`;

  const reports: Record<string, unknown> = {};
  for (const launcher of defaultLaunchers(Bun.env)) {
    measurements.length = 0;
    const result = await takeSnapshots({
      html,
      template: "probe",
      fixture: "default",
      outDir: join(outDir, launcher.name),
      viewports: ["mobile"],
      schemes: ["light", "dark"],
      launchers: [launcher],
    });
    if (!result.ok) {
      console.error(result.reasons.join("\n"));
      process.exitCode = 1;
      break;
    }
    reports[launcher.name] = await Promise.all(
      result.files.map(async ({ path }, index) => {
        const png = await readFile(path);
        return Object.assign({}, measurements[index], {
          pngWidth: png.readUInt32BE(16),
          pngHeight: png.readUInt32BE(20),
        });
      }),
    );
  }
  process.stdout.write(JSON.stringify(reports));
} finally {
  await server.stop(true);
}
