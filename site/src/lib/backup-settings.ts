// The processing container's instance name and its backup settings, apart from src/processor.ts: that module
// imports the whole site (the Astro handler), so pages that only wake the container (lib/schedule.ts) do not import it.

export const PROCESSOR_NAME = 'main';

/** Backup settings for the container, when all of them are set (Worker secrets). */
export function backupSettings(env: Env): Record<string, string> | null {
  const values = {
    B2_KEY_ID: env.B2_KEY_ID,
    B2_APP_KEY: env.B2_APP_KEY,
    B2_BUCKET: env.B2_BUCKET,
    BACKUP_CRYPT_PASSWORD: env.BACKUP_CRYPT_PASSWORD,
    BACKUP_CRYPT_SALT: env.BACKUP_CRYPT_SALT,
  };
  return Object.values(values).every((v) => typeof v === 'string' && v !== '') ? (values as Record<string, string>) : null;
}
