const child = Bun.spawn([process.execPath, "run", "--no-env-file", ...process.argv.slice(2)], {
  terminal: {
    data(_terminal, bytes) {
      process.stdout.write(Buffer.from(bytes));
    },
  },
});

process.exitCode = await child.exited;
child.terminal?.close();
