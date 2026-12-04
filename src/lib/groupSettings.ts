import { apiFetch } from '@/lib/apiFetch';

export async function readGroupSettingsFields(groupId: string, fields: string[]): Promise<Record<string, unknown>> {
  const response = await apiFetch(
    `/api/group/settings?group_id=${encodeURIComponent(groupId)}&view=group_fields&fields=${encodeURIComponent(fields.join(','))}`,
    { credentials: 'include', cache: 'no-store' },
  );
  if (!response.ok) throw new Error(`Failed to load settings (${response.status})`);
  const payload: unknown = await response.json();
  if (!payload || typeof payload !== 'object' || !('fields' in payload)
    || !payload.fields || typeof payload.fields !== 'object' || Array.isArray(payload.fields)) {
    throw new Error('Invalid settings response');
  }
  const result = payload.fields as Record<string, unknown>;
  for (const field of fields) {
    const value = result[field];
    const valid = value === null || (field.endsWith('_custom_ranks') ? Array.isArray(value)
      : field.endsWith('_webhook_url') || field.endsWith('_role_id') || field.endsWith('recruitment_message') || field.endsWith('public_description')
        ? typeof value === 'string' : typeof value === 'boolean');
    if (!Object.hasOwn(result, field) || !valid) throw new Error('Invalid settings response');
  }
  return result;
}
