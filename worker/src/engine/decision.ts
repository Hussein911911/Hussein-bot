import type { Decision, Env, Features, StrategyMode } from '../types';

const hold=(reason:string):Decision=>({action:'HOLD',confidence:0,stopLoss:0,takeProfit:0,reasoning:reason});
function validate(value:unknown):Decision{
  if(!value||typeof value!=='object') throw new Error('AI response is not an object');
  const x=value as Record<string,unknown>;
  if(!['BUY','SELL','HOLD'].includes(String(x.action))) throw new Error('AI action is invalid');
  const confidence=Number(x.confidence),stopLoss=Number(x.stopLoss),takeProfit=Number(x.takeProfit),reasoning=String(x.reasoning??'').trim();
  if(!Number.isFinite(confidence)||confidence<0||confidence>100||!Number.isFinite(stopLoss)||!Number.isFinite(takeProfit)||!reasoning||reasoning.length>1200) throw new Error('AI decision failed schema validation');
  return {action:x.action as Decision['action'],confidence,stopLoss,takeProfit,reasoning};
}
export async function decide(env:Env,mode:StrategyMode,features:Features,symbol='UNKNOWN'):Promise<Decision>{
  if(mode==='TREND_MOMENTUM'){
    const up=features.ema20>features.ema50&&features.ema50>features.ema200&&features.rsi>=52&&features.rsi<=72&&features.volumeRatio>1.05;
    const down=features.ema20<features.ema50&&features.ema50<features.ema200&&features.rsi<=48&&features.rsi>=28&&features.volumeRatio>1.05;
    if(!up&&!down)return hold(`Trend filter: no aligned momentum. RSI ${features.rsi.toFixed(1)}, volume ${features.volumeRatio.toFixed(2)}x.`);
    const action=up?'BUY':'SELL', risk=features.atr*1.5;
    return {action,confidence:Math.min(92,75+Math.min(17,Math.abs(features.ema20-features.ema50)/features.atr*3)),stopLoss:features.price+(up?-risk:risk),takeProfit:features.price+(up?risk*2:risk*-2),reasoning:`Aligned EMA 20/50/200 ${up?'bullish':'bearish'} trend with RSI and relative-volume confirmation.`};
  }
  if(mode==='MEAN_REVERSION'){
    const buy=features.rsi<27&&features.price<features.ema20-features.atr;
    const sell=features.rsi>73&&features.price>features.ema20+features.atr;
    if(!buy&&!sell)return hold(`Mean-reversion trigger absent. RSI ${features.rsi.toFixed(1)}; price remains within the expected band.`);
    const action=buy?'BUY':'SELL',risk=features.atr*1.5;
    return {action,confidence:76,stopLoss:features.price+(buy?-risk:risk),takeProfit:features.price+(buy?risk*2:-risk*2),reasoning:`Extreme RSI ${features.rsi.toFixed(1)} and ATR displacement signal a potential reversion.`};
  }
  if(!env.AI_API_KEY)return hold('AI_HYBRID is fail-closed: configure AI_API_KEY to enable model decisions.');
  const response=await fetch(env.AI_API_URL||'https://api.openai.com/v1/chat/completions',{method:'POST',headers:{Authorization:`Bearer ${env.AI_API_KEY}`,'Content-Type':'application/json'},body:JSON.stringify({model:env.AI_MODEL||'gpt-4o-mini',temperature:0.1,response_format:{type:'json_object'},messages:[{role:'system',content:'You are a cautious crypto risk analyst. Return only a JSON object with action (BUY, SELL, HOLD), confidence (0-100), stopLoss (price), takeProfit (price), reasoning (concise English or Arabic). Use HOLD unless evidence is unusually strong. Any non-HOLD action must have a protective stop and reward/risk >= 1.5. This is an analysis signal, not authorization to trade.'},{role:'user',content:JSON.stringify({symbol,lastCandleTime:features.candles.at(-1)?.startTime,price:features.price,rsi14:features.rsi,ema20:features.ema20,ema50:features.ema50,ema200:features.ema200,atr14:features.atr,volumeRatio:features.volumeRatio,spreadPct:features.spreadPct,recentCandles:features.candles.slice(-20).map(({open,high,low,close,volume})=>({open,high,low,close,volume}))})}]})});
  if(!response.ok)throw new Error(`AI API returned ${response.status}`);
  const data=await response.json() as {choices?:{message?:{content?:string}}[]};
  const content=data.choices?.[0]?.message?.content;
  if(!content)throw new Error('AI API returned no decision content');
  return validate(JSON.parse(content));
}
