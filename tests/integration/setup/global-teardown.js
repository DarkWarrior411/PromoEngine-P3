export default async function globalTeardown() {
  // Stop embedded PostgreSQL so no postgres.exe is left running.
  await globalThis.__EMBEDDED_PG__?.stop();
}
