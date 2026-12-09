import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export async function databaseOptions(mode, env = process.env) {
  const driver = env.CARE_DB_DRIVER ?? 'sqlite';
  if (driver === 'sqlite') {
    const filenames = { local: 'care.sqlite', demo: 'care-demo.sqlite', production: 'care-production.sqlite' };
    return { driver, dbPath: env.CARE_DB || fileURLToPath(new URL('../data/' + filenames[mode], import.meta.url)) };
  }
  if (driver !== 'mysql') throw new Error('CARE_DB_DRIVER 必须为 sqlite 或 mysql');
  return { driver, mysql: {
    host: env.CARE_MYSQL_HOST,
    port: env.CARE_MYSQL_PORT,
    socketPath: env.CARE_MYSQL_SOCKET,
    user: env.CARE_MYSQL_USER,
    password: env.CARE_MYSQL_PASSWORD,
    database: env.CARE_MYSQL_DATABASE,
    ssl: env.CARE_MYSQL_CA_FILE ? { ca: await readFile(env.CARE_MYSQL_CA_FILE), verifyIdentity: true } : undefined,
  } };
}
