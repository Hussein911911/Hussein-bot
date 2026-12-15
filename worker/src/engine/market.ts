import { BybitClient } from '../bybit/client';
import type { Env, Features, Candle, BotConfig } from '../types';

type KlineResult={list:string[][]}; type Book={a:string[][];b:string[][]};
const ema=(values:number[],period:number)=>{
  if(values.length<period) throw new Error(`Need ${period} closes for EMA`);
  const alpha=2/(period+1); let value=values.slice(0,period).reduce((a,b)=>a+b,0)/period;
  for(const next of values.slice(period)) value=next*alpha+value*(1-alpha);
  return value;
};
const rsi=(closes:number[],period=14)=>{
  let gains=0,losses=0;
  for(let i=1;i<=period;i++){const d=closes[i]-closes[i-1];gains+=Math.max(d,0);losses+=Math.max(-d,0);}
  let avgGain=gains/period,avgLoss=losses/period;
  for(let i=period+1;i<closes.length;i++){const d=closes[i]-closes[i-1];avgGain=(avgGain*(period-1)+Math.max(d,0))/period;avgLoss=(avgLoss*(period-1)+Math.max(-d,0))/period;}
  return avgLoss===0?100:100-(100/(1+avgGain/avgLoss));
};
export async function getFeatures(env:Env,config:BotConfig):Promise<Features>{
  const api=new BybitClient({...env,BYBIT_BASE_URL:config.trading_mode==='MAINNET'?'https://api.bybit.com':'https://api-testnet.bybit.com'});
  const [raw,book]=await Promise.all([
    api.publicGet<KlineResult>('/v5/market/kline',{category:'linear',symbol:config.symbol,interval:config.timeframe,limit:250}),
    api.publicGet<Book>('/v5/market/orderbook',{category:'linear',symbol:config.symbol,limit:1}),
  ]);
  const candles:Candle[]=raw.list.map(x=>({startTime:Number(x[0]),open:Number(x[1]),high:Number(x[2]),low:Number(x[3]),close:Number(x[4]),volume:Number(x[5])})).reverse();
  if(candles.length<200||candles.some(c=>![c.open,c.high,c.low,c.close,c.volume].every(Number.isFinite))) throw new Error('Insufficient or invalid candle data');
  const closes=candles.map(c=>c.close), volumes=candles.slice(-21,-1).map(c=>c.volume),averageVolume=volumes.reduce((a,b)=>a+b,0)/Math.max(volumes.length,1);
  if(!(averageVolume>0))throw new Error('Recent average trading volume is zero');
  const ask=Number(book.a[0]?.[0]),bid=Number(book.b[0]?.[0]);
  if(!(ask>0&&bid>0&&ask>=bid)) throw new Error('Invalid order book');
  const trueRanges=candles.slice(1).map((c,i)=>Math.max(c.high-c.low,Math.abs(c.high-candles[i].close),Math.abs(c.low-candles[i].close)));
  const atr=trueRanges.slice(-14).reduce((a,b)=>a+b,0)/14;
  return {price:(ask+bid)/2,rsi:rsi(closes),ema20:ema(closes,20),ema50:ema(closes,50),ema200:ema(closes,200),atr,volumeRatio:candles.at(-1)!.volume/averageVolume,spreadPct:(ask-bid)/((ask+bid)/2)*100,candles:candles.slice(-80)};
}
