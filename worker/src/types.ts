export interface Env {
  BYBIT_API_KEY: string;
  BYBIT_API_SECRET: string;
  BYBIT_MAINNET_API_KEY?: string;
  BYBIT_MAINNET_API_SECRET?: string;
  BYBIT_BASE_URL: string;
  BYBIT_RECV_WINDOW: string;
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  SUPABASE_ANON_KEY: string;
  AI_API_KEY?: string;
  AI_API_URL: string;
  AI_MODEL?: string;
  FRONTEND_ORIGIN: string;
}
export type StrategyMode = 'AI_HYBRID' | 'TREND_MOMENTUM' | 'MEAN_REVERSION';
export interface BotConfig {
  id: string; is_active: boolean; trading_mode: 'TESTNET'|'MAINNET'; symbol: string; timeframe: string;
  risk_per_trade_pct: number; max_daily_loss_pct: number; leverage: number; strategy_mode: StrategyMode; updated_at:string;
}
export interface Candle { startTime: number; open: number; high: number; low: number; close: number; volume: number; }
export interface Features { price:number; rsi:number; ema20:number; ema50:number; ema200:number; atr:number; volumeRatio:number; spreadPct:number; candles:Candle[]; }
export interface Decision { action:'BUY'|'SELL'|'HOLD'; confidence:number; stopLoss:number; takeProfit:number; reasoning:string; }
export interface BybitResult<T> { retCode:number; retMsg:string; result:T; time:number; }
export interface Position { symbol:string; side:string; size:string; avgPrice:string; markPrice:string; unrealisedPnl:string; positionIdx:number; }
