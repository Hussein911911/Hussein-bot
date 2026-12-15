-- Obsidian Quantum schema. Safe to re-run; service_role is used by the Worker.
begin;
create extension if not exists pgcrypto;

create table if not exists public.bot_config (
  id uuid primary key default gen_random_uuid(),
  is_active boolean not null default false,
  trading_mode text not null default 'TESTNET' check (trading_mode in ('TESTNET','MAINNET')),
  symbol text not null default 'BTCUSDT' check (symbol ~ '^[A-Z0-9]{5,20}$'),
  timeframe text not null default '15' check (timeframe in ('1','3','5','15','30','60','120','240','360','720','D')),
  risk_per_trade_pct numeric(6,3) not null default 1.0 check (risk_per_trade_pct > 0 and risk_per_trade_pct <= 2.0),
  max_daily_loss_pct numeric(6,3) not null default 3.0 check (max_daily_loss_pct > 0 and max_daily_loss_pct <= 10.0),
  leverage integer not null default 3 check (leverage between 1 and 20),
  strategy_mode text not null default 'AI_HYBRID' check (strategy_mode in ('AI_HYBRID','TREND_MOMENTUM','MEAN_REVERSION')),
  updated_at timestamptz not null default now()
);

create table if not exists public.trades (
  id uuid primary key default gen_random_uuid(),
  order_id text not null unique,
  symbol text not null,
  side text not null check (side in ('Buy','Sell')),
  entry_price numeric(24,10) not null,
  exit_price numeric(24,10),
  qty numeric(24,10) not null check (qty > 0),
  stop_loss numeric(24,10) not null,
  take_profit numeric(24,10) not null,
  pnl numeric(24,10) not null default 0,
  pnl_pct numeric(12,6) not null default 0,
  status text not null check (status in ('OPEN','CLOSED','CANCELED')),
  ai_confidence numeric(5,2) not null default 0 check (ai_confidence between 0 and 100),
  ai_reasoning text not null default '',
  opened_at timestamptz not null default now(),
  closed_at timestamptz,
  constraint trades_geometry_chk check ((side = 'Buy' and stop_loss < entry_price and take_profit > entry_price) or (side = 'Sell' and stop_loss > entry_price and take_profit < entry_price))
);

create table if not exists public.agent_logs (
  id uuid primary key default gen_random_uuid(),
  level text not null check (level in ('INFO','SIGNAL','EXECUTION','RISK_GUARD','ERROR')),
  title text not null,
  message text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.equity_snapshots (
  id uuid primary key default gen_random_uuid(),
  balance numeric(24,10) not null,
  unrealized_pnl numeric(24,10) not null default 0,
  recorded_at timestamptz not null default now()
);

create index if not exists trades_opened_at_idx on public.trades (opened_at desc);
create index if not exists trades_status_idx on public.trades (status);
create unique index if not exists trades_one_open_position_per_symbol_idx on public.trades (symbol) where status = 'OPEN';
create index if not exists logs_created_at_idx on public.agent_logs (created_at desc);
create index if not exists equity_recorded_at_idx on public.equity_snapshots (recorded_at desc);

insert into public.bot_config (is_active, trading_mode, symbol)
select false, 'TESTNET', 'BTCUSDT'
where not exists (select 1 from public.bot_config);

alter table public.bot_config enable row level security;
alter table public.trades enable row level security;
alter table public.agent_logs enable row level security;
alter table public.equity_snapshots enable row level security;

drop policy if exists "authenticated readers" on public.bot_config;
drop policy if exists "quant admins manage config" on public.bot_config;
drop policy if exists "operators read bot_config" on public.bot_config;
drop policy if exists "authenticated readers" on public.trades;
drop policy if exists "quant admins manage trades" on public.trades;
drop policy if exists "operators read trades" on public.trades;
drop policy if exists "authenticated readers" on public.agent_logs;
drop policy if exists "quant admins manage logs" on public.agent_logs;
drop policy if exists "operators read agent_logs" on public.agent_logs;
drop policy if exists "authenticated readers" on public.equity_snapshots;
drop policy if exists "quant admins manage equity" on public.equity_snapshots;
drop policy if exists "operators read equity_snapshots" on public.equity_snapshots;
create policy "authenticated readers" on public.bot_config for select to authenticated using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'quant_admin');
create policy "authenticated readers" on public.trades for select to authenticated using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'quant_admin');
create policy "authenticated readers" on public.agent_logs for select to authenticated using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'quant_admin');
create policy "authenticated readers" on public.equity_snapshots for select to authenticated using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'quant_admin');

revoke all privileges on public.bot_config, public.trades, public.agent_logs, public.equity_snapshots from anon, authenticated;
grant select on public.bot_config, public.trades, public.agent_logs, public.equity_snapshots to authenticated;
grant all on public.bot_config, public.trades, public.agent_logs, public.equity_snapshots to service_role;

do $$ declare t text; begin
  foreach t in array array['bot_config','trades','agent_logs','equity_snapshots'] loop
    if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename=t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
commit;
