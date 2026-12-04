const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

/** JSON-lines logger. Extra fields are merged into each line. */
export function createLogger({ level = 'info', base = {} } = {}) {
  const min = LEVELS[level] ?? LEVELS.info;
  const log = (lvl) => (msg, fields = {}) => {
    if (LEVELS[lvl] < min) return;
    process.stdout.write(`${JSON.stringify({ time: new Date().toISOString(), level: lvl, msg, ...base, ...fields })}\n`);
  };
  return { debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error') };
}
