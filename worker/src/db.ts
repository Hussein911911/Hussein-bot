import type { Env } from './types';

export async function db<T>(env:Env, path:string, init:RequestInit = {}):Promise<T> {
  const response = await fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      'Content-Type':'application/json', Prefer:'return=representation',
      ...init.headers,
    },
  });
  if (!response.ok) throw new Error(`Supabase ${response.status}: ${await response.text()}`);
  if (response.status === 204) return undefined as T;
  return await response.json() as T;
}

export async function log(env:Env, level:string, title:string, message:string, metadata:Record<string,unknown> = {}) {
  await db(env,'agent_logs',{method:'POST',body:JSON.stringify({level,title,message,metadata})});
}
export async function getConfig(env:Env) {
  const rows = await db<import('./types').BotConfig[]>(env,'bot_config?select=*&order=updated_at.desc&limit=1');
  if (!rows[0]) throw new Error('bot_config has no seeded row');
  return rows[0];
}
