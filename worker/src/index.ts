import type { BotConfig, Env } from './types';
import { getConfig, db, log } from './db';
import { getFeatures } from './engine/market';
import { decide } from './engine/decision';
import { closeAll, enforceDailyGuard, executeDecision, getAccountState, reconcileTrades } from './engine/execution';
import { requireAdmin } from './auth';

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}});
async function scan(env:Env,manual=false){
  const config=await getConfig(env);
  const state=await getAccountState(env,config);
  await reconcileTrades(env,config,state);
  if(new Date().getUTCMinutes()%5===0)await db(env,'equity_snapshots',{method:'POST',body:JSON.stringify({balance:state.equity,unrealized_pnl:state.unrealized})});
  if(await enforceDailyGuard(env,config,state))return {status:'circuit_breaker',dailyLossPct:state.dailyLossPct};
  if(!config.is_active&&!manual)return {status:'paused'};
  const features=await getFeatures(env,config);
  const decision=await decide(env,config.strategy_mode,features,config.symbol);
  await log(env,'INFO',manual?'Manual scan completed':'Scheduled market scan',`${config.symbol} ${config.timeframe}m · price ${features.price} · RSI ${features.rsi.toFixed(1)} · spread ${features.spreadPct.toFixed(4)}%.`,{features:{price:features.price,rsi:features.rsi,ema20:features.ema20,ema50:features.ema50,ema200:features.ema200,atr:features.atr,volumeRatio:features.volumeRatio,spreadPct:features.spreadPct},decision});
  await executeDecision(env,config,features,decision,state);
  return {status:'ok',decision,features:{price:features.price,rsi:features.rsi,ema20:features.ema20,ema50:features.ema50,ema200:features.ema200,atr:features.atr,volumeRatio:features.volumeRatio,spreadPct:features.spreadPct}};
}
async function route(request:Request,env:Env){
  const url=new URL(request.url);
  if(request.method==='GET'&&url.pathname==='/api/health')return json({ok:true,service:'obsidian-quantum-worker',time:new Date().toISOString()});
  if(request.method==='OPTIONS')return new Response(null,{status:204});
  if(request.method!=='POST')return json({error:'Method not allowed'},405);
  try{
    await requireAdmin(request,env);
    if(url.pathname==='/api/bot/toggle'){
      const body=await request.json() as {is_active?:unknown};
      if(typeof body.is_active!=='boolean')return json({error:'is_active must be a boolean'},400);
      const config=await getConfig(env);
      if(body.is_active){
        const state=await getAccountState(env,config);
        if(state.dailyLossPct>=config.max_daily_loss_pct)return json({error:'Daily drawdown limit reached; reset after UTC day rollover or adjust policy.'},409);
      }
      await db(env,`bot_config?id=eq.${config.id}`,{method:'PATCH',body:JSON.stringify({is_active:body.is_active,updated_at:new Date().toISOString()})});
      await log(env,'INFO',body.is_active?'Agent enabled':'Agent disabled',body.is_active?'Master switch enabled by authenticated administrator.':'Master switch disabled by authenticated administrator.',{});
      return json({ok:true,is_active:body.is_active});
    }
    if(url.pathname==='/api/bot/config'){
      const body=await request.json() as Record<string,unknown>,config=await getConfig(env);
      if(config.is_active)return json({error:'Pause the agent before changing strategy or risk parameters.'},409);
      const symbol=String(body.symbol??'').trim().toUpperCase(),timeframe=String(body.timeframe??''),mode=String(body.trading_mode??''),strategy=String(body.strategy_mode??''),risk=Number(body.risk_per_trade_pct),daily=Number(body.max_daily_loss_pct),leverage=Number(body.leverage);
      if(!/^[A-Z0-9]{5,20}$/.test(symbol)||!['1','3','5','15','30','60','120','240','360','720','D'].includes(timeframe)||!['TESTNET','MAINNET'].includes(mode)||!['AI_HYBRID','TREND_MOMENTUM','MEAN_REVERSION'].includes(strategy)||!Number.isFinite(risk)||risk<0.1||risk>2||!Number.isFinite(daily)||daily<0.5||daily>10||!Number.isInteger(leverage)||leverage<1||leverage>20)return json({error:'One or more settings are outside the supported safety limits.'},400);
      const currentState=await getAccountState(env,config);
      if(currentState.positions.length)return json({error:'Close all exchange positions before updating strategy or risk controls.'},409);
      if(mode!==config.trading_mode){const nextState=await getAccountState(env,{...config,trading_mode:mode as BotConfig['trading_mode']});if(nextState.positions.length)return json({error:`Close all ${mode} positions before switching trading mode.`},409);}
      const patch={symbol,timeframe,trading_mode:mode,risk_per_trade_pct:risk,max_daily_loss_pct:daily,leverage,strategy_mode:strategy,updated_at:new Date().toISOString()};
      await db(env,`bot_config?id=eq.${config.id}`,{method:'PATCH',body:JSON.stringify(patch)});
      await log(env,'INFO','Risk configuration updated','Authenticated administrator saved strategy and risk controls.',patch);
      return json({ok:true,config:{...config,...patch}});
    }
    if(url.pathname==='/api/bot/close-all'){
      const config=await getConfig(env);
      let pauseError:unknown;
      try{await db(env,`bot_config?id=eq.${config.id}`,{method:'PATCH',body:JSON.stringify({is_active:false,updated_at:new Date().toISOString()})});}catch(error){pauseError=error;}
      const closed=await closeAll(env,config);
      if(pauseError)throw new Error(`Close orders submitted for ${closed} position(s), but the database could not persist the paused state: ${String(pauseError)}`);
      return json({ok:true,submitted:closed,is_active:false});
    }
    if(url.pathname==='/api/bot/trigger-scan')return json(await scan(env,true));
    return json({error:'Not found'},404);
  }catch(error){
    if(error instanceof Response)return error;
    const message=error instanceof Error?error.message:'Unexpected worker error';
    try{await log(env,'ERROR','Worker request failed',message,{path:url.pathname});}catch{}
    return json({error:message},500);
  }
}
export default {
  async fetch(request:Request,env:Env){
    const origin=request.headers.get('Origin');
    const allowed=origin===env.FRONTEND_ORIGIN||!!origin&&/^https:\/\/[a-z0-9-]+\.([a-z0-9-]+\.)?e2b\.app$/i.test(origin);
    const headers=new Headers({'Vary':'Origin','Access-Control-Allow-Methods':'GET,POST,OPTIONS','Access-Control-Allow-Headers':'Authorization,Content-Type','Access-Control-Max-Age':'86400'});
    if(origin&&allowed)headers.set('Access-Control-Allow-Origin',origin);
    const response=await route(request,env);
    const out=new Response(response.body,response);headers.forEach((v,k)=>out.headers.set(k,v));return out;
  },
  async scheduled(_event:ScheduledController,env:Env,ctx:ExecutionContext){
    ctx.waitUntil(scan(env).catch(async error=>{try{await log(env,'ERROR','Scheduled scan failed',error instanceof Error?error.message:String(error),{});}catch{}}));
  },
};
