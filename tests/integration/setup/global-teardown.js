import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export default async function globalTeardown() {
  const pg = globalThis.__EMBEDDED_PG__;
  if (!pg) return;
  // Stop embedded PostgreSQL with a bounded timeout so Windows child-process/stdio handles never hang Jest.
  await Promise.race([
    pg.stop().catch(() => {}),
    new Promise((r) => setTimeout(r, 2000).unref()),
  ]);
  if (pg.process) {
    try { pg.process.kill('SIGKILL'); } catch { /* already exited */ }
    pg.process.stdin?.destroy();
    pg.process.stdout?.destroy();
    pg.process.stderr?.destroy();
    pg.process.unref();
    pg.process = undefined;
  }
  const databaseDir = fileURLToPath(new URL('../../../temp/pg-test', import.meta.url));
  try {
    fs.rmSync(databaseDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  } catch { /* best-effort cleanup */ }
}
