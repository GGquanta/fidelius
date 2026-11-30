import { AUDIT_LIMIT, getJson, keys, putJson, type AuditEntry } from "./types";

export async function appendAudit(env: Env, recordId: string, entry: AuditEntry): Promise<void> {
  const current = (await getJson<{ entries: AuditEntry[] }>(env.FIDELIUS, keys.audit(recordId))) ?? {
    entries: [],
  };
  current.entries.push(entry);
  if (current.entries.length > AUDIT_LIMIT) {
    current.entries = current.entries.slice(-AUDIT_LIMIT);
  }
  await putJson(env.FIDELIUS, keys.audit(recordId), current);
}
