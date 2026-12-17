import { apiFetch } from '@/lib/api-fetch';
import { WorkspaceSettingsSchema } from '@/lib/contracts';

export const settingsKey = ['app-settings'] as const;

export async function requestSettings(init: RequestInit) {
  const res = await apiFetch('/api/settings?view=workspace', init);
  if (!res.ok) throw new Error('Settings ' + res.status);
  return WorkspaceSettingsSchema.parse(await res.json());
}
