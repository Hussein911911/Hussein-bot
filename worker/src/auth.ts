import type { Env } from './types';
export async function requireAdmin(request:Request,env:Env){
  const token=request.headers.get('Authorization')?.replace(/^Bearer\s+/i,'');
  if(!token||!env.SUPABASE_ANON_KEY)throw new Response('Authentication required',{status:401});
  const res=await fetch(`${env.SUPABASE_URL}/auth/v1/user`,{headers:{apikey:env.SUPABASE_ANON_KEY,Authorization:`Bearer ${token}`}});
  if(!res.ok)throw new Response('Invalid or expired session',{status:401});
  const user=await res.json() as {app_metadata?:{role?:string}};
  if(user.app_metadata?.role!=='quant_admin')throw new Response('Administrator access required',{status:403});
  return user;
}
