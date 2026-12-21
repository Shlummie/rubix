/**
 * Runs at build time, as a Bun macro, to embed the bundled worker as a string.
 * Browsers refuse to load worker files for a page opened straight from disk.
 */
export function workerSource(): string {
  // A macro can't call Bun.build: it would wait on the bundler that is running it.
  const { success, stdout, stderr } = Bun.spawnSync({
    cmd: [
      process.execPath, "build", `${import.meta.dir}/solver.worker.ts`,
      "--target=browser", "--minify",
    ],
    windowsHide: true,
  });
  if (!success) throw new Error(stderr.toString());
  return stdout.toString();
}
