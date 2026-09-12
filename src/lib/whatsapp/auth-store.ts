import {
  BufferJSON,
  initAuthCreds,
  proto,
  type AuthenticationCreds,
  type AuthenticationState,
  type SignalDataTypeMap,
} from '@whiskeysockets/baileys';
import { prisma } from '../prisma';
import { encrypt, decrypt } from '../crypto';
import { scoped } from '../logger';

const log = scoped('wa-auth-store');

/**
 * Baileys auth state persisted in PostgreSQL, AES-256-GCM encrypted at rest.
 * Replaces useMultiFileAuthState so sessions survive restarts, redeploys and
 * ephemeral filesystems — and credentials are never written in plain text.
 */
export async function usePostgresAuthState(accountId: string): Promise<{
  state: AuthenticationState;
  saveCreds: () => Promise<void>;
  clear: () => Promise<void>;
}> {
  const readKey = async (key: string): Promise<any | null> => {
    const row = await prisma.whatsAppSession.findUnique({
      where: { accountId_key: { accountId, key } },
      select: { dataEnc: true },
    });
    if (!row) return null;
    try {
      return JSON.parse(decrypt(row.dataEnc), BufferJSON.reviver);
    } catch (e) {
      log.error({ accountId, key, err: String(e) }, 'failed to decrypt session row');
      return null;
    }
  };

  const writeKey = async (key: string, value: unknown) => {
    const dataEnc = encrypt(JSON.stringify(value, BufferJSON.replacer));
    await prisma.whatsAppSession.upsert({
      where: { accountId_key: { accountId, key } },
      create: { accountId, key, dataEnc },
      update: { dataEnc },
    });
  };

  const removeKey = async (key: string) => {
    await prisma.whatsAppSession.deleteMany({ where: { accountId, key } });
  };

  const creds: AuthenticationCreds = (await readKey('creds')) || initAuthCreds();

  return {
    state: {
      creds,
      keys: {
        get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
          const result: { [id: string]: SignalDataTypeMap[T] } = {};
          await Promise.all(
            ids.map(async (id) => {
              let value = await readKey(`${type}-${id}`);
              if (type === 'app-state-sync-key' && value) {
                value = proto.Message.AppStateSyncKeyData.fromObject(value);
              }
              if (value) result[id] = value;
            }),
          );
          return result;
        },
        set: async (data) => {
          const ops: Promise<unknown>[] = [];
          for (const type in data) {
            for (const id in (data as any)[type]) {
              const value = (data as any)[type][id];
              const key = `${type}-${id}`;
              ops.push(value ? writeKey(key, value) : removeKey(key));
            }
          }
          await Promise.all(ops);
        },
      },
    },
    saveCreds: async () => writeKey('creds', creds),
    clear: async () => {
      await prisma.whatsAppSession.deleteMany({ where: { accountId } });
    },
  };
}
