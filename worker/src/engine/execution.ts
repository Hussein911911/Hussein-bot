import { BybitClient } from '../bybit/client';
import { db, getConfig, log } from '../db';
import type { BotConfig, Env, Features, Decision, Position } from '../types';

const bybitFor=(env:Env,config:BotConfig)=>new BybitClient(config.trading_mode==='MAINNET'?{...env,BYBIT_BASE_URL:'https://api.bybit.com',BYBIT_API_KEY:env.BYBIT_MAINNET_API_KEY||'',BYBIT_API_SECRET:env.BYBIT_MAINNET_API_SECRET||''}:{...env,BYBIT_BASE_URL:'https://api-testnet.bybit.com'});
type Wallet={list:{totalEquity:string;totalWalletBalance:string;totalPerpUPL:string;coin:{coin:string,equity:string,walletBalance:string,unrealisedPnl:string}[]}[]};
type ClosedPnl={list:{closedPnl:string;avgEntryPrice?:string;avgExitPrice?:string;qty?:string;side?:string;updatedTime?:string}[];nextPageCursor?:string}; type Instruments={list:{lotSizeFilter:{qtyStep:string,minOrderQty:string,maxMktOrderQty:string};priceFilter:{tickSize:string}}[]};
type PositionResult={list:Position[]};
export interface AccountState {equity:number;walletBalance:number;unrealized:number;dailyPnl:number;dailyLossPct:number;positions:Position[];}
const n=(v:string|number|undefined)=>Number(v??0);
const quantize=(value:number,step:number,roundUp:boolean)=>step>0?(roundUp?Math.ceil(value/step-1e-10):Math.floor(value/step+1e-10))*step:value;
const decimals=(step:string)=>{const text=String(step);return text.includes('e-')?Number(text.split('e-')[1]):(text.split('.')[1]||'').length;};
async function closedPnlSince(api:BybitClient,startTime:number,symbol?:string){
  const rows:ClosedPnl['list']=[];let cursor:string|undefined;let page=0;
  do{const result=await api.get<ClosedPnl>('/v5/position/closed-pnl',{category:'linear',...(symbol?{symbol}:{}),startTime,endTime:Date.now(),limit:100,...(cursor?{cursor}:{})});rows.push(...result.list);cursor=result.nextPageCursor||undefined;page++;}while(cursor&&page<20);
  if(cursor)throw new Error('Closed PnL pagination exceeded the 2,000-record safety limit');
  return rows;
}
export async function getAccountState(env:Env,config:BotConfig):Promise<AccountState>{
  const api=bybitFor(env,config),now=new Date(),midnight=Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate());
  const [wallet,pos,closed]=await Promise.all([
    api.get<Wallet>('/v5/account/wallet-balance',{accountType:'UNIFIED',coin:'USDT'}),
    api.get<PositionResult>('/v5/position/list',{category:'linear',settleCoin:'USDT',limit:200}),
    closedPnlSince(api,midnight),
  ]);
  const row=wallet.list[0];if(!row)throw new Error('No unified account balance returned');
  const positions=pos.list.filter(p=>n(p.size)>0);
  const realized=closed.reduce((a,x)=>a+n(x.closedPnl),0),unrealized=positions.reduce((a,p)=>a+n(p.unrealisedPnl),0);
  const equity=n(row.totalEquity),startEquity=equity-realized-unrealized;
  const dailyPnl=realized+unrealized;
  return {equity,walletBalance:n(row.totalWalletBalance),unrealized,dailyPnl,dailyLossPct:startEquity>0?Math.max(0,-dailyPnl/startEquity*100):100,positions};
}
export async function closeAll(env:Env,config:BotConfig){
  const api=bybitFor(env,config),{list}=await api.get<PositionResult>('/v5/position/list',{category:'linear',settleCoin:'USDT',limit:200});
  const open=list.filter(p=>n(p.size)>0);
  const outcomes=await Promise.allSettled(open.map(p=>api.post('/v5/order/create',{category:'linear',symbol:p.symbol,side:p.side==='Buy'?'Sell':'Buy',orderType:'Market',qty:p.size,reduceOnly:true,positionIdx:p.positionIdx||0})));
  const errors=outcomes.filter(x=>x.status==='rejected');
  if(errors.length)throw new Error(`Failed to close ${errors.length} of ${open.length} positions: ${errors.map(x=>x.status==='rejected'?String(x.reason):'').join('; ')}`);
  await log(env,'EXECUTION','Close all positions',`Submitted ${open.length} reduce-only market close order(s).`,{symbols:open.map(x=>x.symbol)});
  return open.length;
}
export async function reconcileTrades(env:Env,config:BotConfig,state:AccountState){
  const open=await db<{id:string;symbol:string;side:'Buy'|'Sell';entry_price:number;qty:number;opened_at:string}[]>(env,'trades?select=id,symbol,side,entry_price,qty,opened_at&status=eq.OPEN&order=opened_at.asc&limit=500');
  const api=bybitFor(env,config);
  for(const trade of open){
    const live=state.positions.find(p=>p.symbol===trade.symbol&&p.side===trade.side&&n(p.size)>0);
    if(live){
      const pnl=n(live.unrealisedPnl),notional=n(trade.entry_price)*n(trade.qty);
      await db(env,`trades?id=eq.${trade.id}`,{method:'PATCH',body:JSON.stringify({pnl,pnl_pct:notional>0?pnl/notional*100:0})});
      continue;
    }
    const history=await closedPnlSince(api,Math.max(Date.parse(trade.opened_at),Date.now()-6*24*60*60*1000),trade.symbol);
    const entry=n(trade.entry_price),requested=n(trade.qty);
    const matches=history.filter(item=>item.side===trade.side&&n(item.avgEntryPrice)>0&&Math.abs(n(item.avgEntryPrice)-entry)<=Math.max(entry*.02,.01)&&(!item.updatedTime||Date.parse(item.updatedTime)>=Date.parse(trade.opened_at)));
    const closedQty=matches.reduce((sum,item)=>sum+n(item.qty),0);
    if(matches.length&&requested>0&&closedQty>=requested*.98){
      const pnl=matches.reduce((sum,item)=>sum+n(item.closedPnl),0),exit=matches.reduce((sum,item)=>sum+n(item.avgExitPrice)*n(item.qty),0)/closedQty;
      const closedAt=new Date(Math.max(...matches.map(item=>Date.parse(item.updatedTime||trade.opened_at)))).toISOString();
      await db(env,`trades?id=eq.${trade.id}`,{method:'PATCH',body:JSON.stringify({status:'CLOSED',exit_price:exit,pnl,pnl_pct:entry*closedQty>0?pnl/(entry*closedQty)*100:0,closed_at:closedAt})});
      await log(env,'EXECUTION','Position reconciled',`${trade.symbol} ${trade.side} closed; exchange settlement was matched to the ledger.`,{tradeId:trade.id,qty:closedQty,pnl,exitPrice:exit});
    }
  }
}

export async function enforceDailyGuard(env:Env,config:BotConfig,state:AccountState){
  if(state.dailyLossPct<config.max_daily_loss_pct)return false;
  if(config.is_active){
    await db(env,`bot_config?id=eq.${config.id}`,{method:'PATCH',body:JSON.stringify({is_active:false,updated_at:new Date().toISOString()})});
    await log(env,'RISK_GUARD','Daily drawdown circuit breaker',`Daily loss ${state.dailyLossPct.toFixed(2)}% reached the ${config.max_daily_loss_pct}% limit. Trading disabled; closing positions.`,{dailyPnl:state.dailyPnl,dailyLossPct:state.dailyLossPct,limitPct:config.max_daily_loss_pct});
  }
  if(state.positions.length){try{await closeAll(env,config);}catch(error){await log(env,'ERROR','Emergency close failed',String(error),{});throw error;}}
  return true;
}
export async function executeDecision(env:Env,config:BotConfig,features:Features,decision:Decision,state:AccountState){
  const fresh=await getConfig(env);
  if(!fresh.is_active){await log(env,'INFO','Scan skipped','Master switch is OFF; no order was considered.',{});return;}
  if(fresh.updated_at!==config.updated_at){await log(env,'RISK_GUARD','Signal invalidated','Configuration changed while market analysis was running; wait for the next scan.',{});return;}
  config=fresh;
  if(decision.action==='HOLD'){await log(env,'SIGNAL','No trade signal',decision.reasoning,{confidence:decision.confidence,price:features.price,rsi:features.rsi,ema20:features.ema20,ema50:features.ema50,ema200:features.ema200,atr:features.atr,volumeRatio:features.volumeRatio,spreadPct:features.spreadPct});return;}
  if(decision.confidence<75){await log(env,'RISK_GUARD','Signal rejected','Confidence is below the hard 75% threshold.',{confidence:decision.confidence});return;}
  if(state.positions.some(p=>p.symbol===config.symbol&&n(p.size)>0)){await log(env,'RISK_GUARD','Signal rejected','An open position already exists for this symbol.',{symbol:config.symbol});return;}
  const outstanding=await db<{id:string}[]>(env,`trades?select=id&symbol=eq.${config.symbol}&status=eq.OPEN&limit=1`);
  if(outstanding.length){await log(env,'RISK_GUARD','Signal rejected','An unsettled ledger position already exists for this symbol.',{symbol:config.symbol});return;}
  const price=features.price;
  const directionValid=decision.action==='BUY'?decision.stopLoss<price&&decision.takeProfit>price:decision.stopLoss>price&&decision.takeProfit<price;
  if(!directionValid){await log(env,'RISK_GUARD','Signal rejected','Stop/target is invalid for the proposed trade direction.',{price,stopLoss:decision.stopLoss,takeProfit:decision.takeProfit});return;}
  if(features.spreadPct>0.15){await log(env,'RISK_GUARD','Signal rejected','Order-book spread exceeds 0.15%.',{spreadPct:features.spreadPct});return;}
  const api=bybitFor(env,config);
  const instrument=await api.publicGet<Instruments>('/v5/market/instruments-info',{category:'linear',symbol:config.symbol});
  const spec=instrument.list[0];if(!spec)throw new Error(`No linear instrument metadata for ${config.symbol}`);
  const step=n(spec.lotSizeFilter.qtyStep),min=n(spec.lotSizeFilter.minOrderQty),max=n(spec.lotSizeFilter.maxMktOrderQty),tick=n(spec.priceFilter.tickSize);
  const stopPrice=quantize(decision.stopLoss,tick,decision.action==='BUY'),targetPrice=quantize(decision.takeProfit,tick,decision.action==='SELL');
  const stopDistance=Math.abs(price-stopPrice),rewardDistance=Math.abs(targetPrice-price),rewardRisk=rewardDistance/stopDistance;
  if(!(stopDistance>0&&rewardRisk>=1.5)){await log(env,'RISK_GUARD','Signal rejected','Exchange tick-size rounding would invalidate the stop or reduce reward-to-risk below 1.5.',{price,stopPrice,targetPrice,rewardRisk});return;}
  const rawQty=state.equity*(config.risk_per_trade_pct/100)/stopDistance;
  const qty=step>0?Math.floor(rawQty/step)*step:0;
  const precision=decimals(String(spec.lotSizeFilter.qtyStep));
  if(!Number.isFinite(qty)||qty<min||qty>max){await log(env,'RISK_GUARD','Signal rejected','Calculated position size falls outside exchange quantity limits.',{rawQty,qty,min,max});return;}
  const initialMargin=qty*price/config.leverage;
  if(initialMargin>state.walletBalance*.9){await log(env,'RISK_GUARD','Signal rejected','Calculated size would consume more than 90% of available wallet balance at configured leverage.',{initialMargin,walletBalance:state.walletBalance,leverage:config.leverage});return;}
  try{await api.post('/v5/position/set-leverage',{category:'linear',symbol:config.symbol,buyLeverage:String(config.leverage),sellLeverage:String(config.leverage)});}catch(error){if(!String(error).includes('110043'))throw error;}
  const clientOrderId=crypto.randomUUID().replaceAll('-','');
  const [intent]=await db<{id:string}[]>(env,'trades',{method:'POST',body:JSON.stringify({order_id:clientOrderId,symbol:config.symbol,side:decision.action==='BUY'?'Buy':'Sell',entry_price:price,qty,stop_loss:stopPrice,take_profit:targetPrice,pnl:0,pnl_pct:0,status:'OPEN',ai_confidence:decision.confidence,ai_reasoning:decision.reasoning})});
  if(!intent)throw new Error('Could not persist the order intent; exchange submission was not attempted');
  const beforeSubmit=await getConfig(env);
  if(!beforeSubmit.is_active||beforeSubmit.updated_at!==config.updated_at){await db(env,`trades?id=eq.${intent.id}`,{method:'PATCH',body:JSON.stringify({status:'CANCELED',closed_at:new Date().toISOString(),ai_reasoning:'Master switch or configuration changed before exchange submission.'})});await log(env,'RISK_GUARD','Order prevented','The master switch or strategy configuration changed before the exchange request.',{clientOrderId});return;}
  let result:{orderId:string};
  try{result=await api.post<{orderId:string}>('/v5/order/create',{category:'linear',symbol:config.symbol,side:decision.action==='BUY'?'Buy':'Sell',orderType:'Market',qty:qty.toFixed(precision),positionIdx:0,orderLinkId:clientOrderId,tpslMode:'Full',stopLoss:stopPrice.toFixed(decimals(String(spec.priceFilter.tickSize))),takeProfit:targetPrice.toFixed(decimals(String(spec.priceFilter.tickSize))),slTriggerBy:'MarkPrice',tpTriggerBy:'MarkPrice'});}
  catch(error){if(/^Error: Bybit \d+:/.test(String(error)))await db(env,`trades?id=eq.${intent.id}`,{method:'PATCH',body:JSON.stringify({status:'CANCELED',closed_at:new Date().toISOString(),ai_reasoning:`Order rejected by exchange: ${String(error)}`})});throw error;}
  await db(env,`trades?id=eq.${intent.id}`,{method:'PATCH',body:JSON.stringify({order_id:result.orderId})});
  await log(env,'EXECUTION','Market order submitted',`${decision.action} ${qty.toFixed(precision)} ${config.symbol}; attached stop and target.`,{orderId:result.orderId,clientOrderId,confidence:decision.confidence,stopLoss:stopPrice,takeProfit:targetPrice,estimatedRisk:qty*stopDistance});
}
