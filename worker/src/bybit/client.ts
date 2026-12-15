import type { Env, BybitResult } from '../types';

const encoder = new TextEncoder();
const toHex = (bytes:ArrayBuffer) => [...new Uint8Array(bytes)].map(v=>v.toString(16).padStart(2,'0')).join('');
async function hmac(secret:string, value:string) {
  const key = await crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return toHex(await crypto.subtle.sign('HMAC',key,encoder.encode(value)));
}
export class BybitClient {
  constructor(private env:Env) {}
  private async request<T>(method:'GET'|'POST', path:string, params:Record<string,string|number|boolean> = {}) {
    if(!this.env.BYBIT_API_KEY||!this.env.BYBIT_API_SECRET)throw new Error('Bybit credentials for the selected trading mode are not configured');
    const timestamp = Date.now().toString();
    const recv = this.env.BYBIT_RECV_WINDOW || '5000';
    const sorted = Object.entries(params).sort(([a],[b])=>a.localeCompare(b));
    const query = sorted.map(([k,v])=>`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&');
    const body = method === 'POST' ? JSON.stringify(Object.fromEntries(sorted)) : '';
    const signature = await hmac(this.env.BYBIT_API_SECRET,`${timestamp}${this.env.BYBIT_API_KEY}${recv}${method==='GET'?query:body}`);
    const url = `${this.env.BYBIT_BASE_URL}${path}${method==='GET'&&query?`?${query}`:''}`;
    const response = await fetch(url,{method,headers:{'Content-Type':'application/json','X-BAPI-API-KEY':this.env.BYBIT_API_KEY,'X-BAPI-SIGN':signature,'X-BAPI-SIGN-TYPE':'2','X-BAPI-TIMESTAMP':timestamp,'X-BAPI-RECV-WINDOW':recv},...(method==='POST'?{body}:{})});
    if(!response.ok) throw new Error(`Bybit HTTP ${response.status}: ${await response.text()}`);
    const data = await response.json() as BybitResult<T>;
    if(data.retCode!==0) throw new Error(`Bybit ${data.retCode}: ${data.retMsg}`);
    return data.result;
  }
  async publicGet<T>(path:string,params:Record<string,string|number>) {
    const query=new URLSearchParams(Object.entries(params).map(([k,v])=>[k,String(v)]));
    const res=await fetch(`${this.env.BYBIT_BASE_URL}${path}?${query}`);
    if(!res.ok) throw new Error(`Bybit public HTTP ${res.status}`);
    const data=await res.json() as BybitResult<T>;
    if(data.retCode!==0) throw new Error(`Bybit ${data.retCode}: ${data.retMsg}`);
    return data.result;
  }
  get<T>(path:string,params:Record<string,string|number|boolean>={}) {return this.request<T>('GET',path,params);}
  post<T>(path:string,params:Record<string,string|number|boolean>) {return this.request<T>('POST',path,params);}
}
