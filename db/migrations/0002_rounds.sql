-- Parimutuel rounds (StocMoonRounds), indexed from contract events. Round ids are uint256, stored as decimal text.

create table if not exists rounds (
  chain_id      integer not null,
  round_id      text not null,
  asset         text not null,
  duration      integer not null,
  lock_time     timestamptz not null,
  feed          text,
  outcome       text not null default 'NONE' check (outcome in ('NONE', 'UP', 'DOWN', 'REFUND', 'INVALID')),
  up_pool       numeric not null default 0,
  down_pool     numeric not null default 0,
  fee           numeric not null default 0,
  lock_price    numeric,
  close_price   numeric,
  settled_at    timestamptz,
  primary key (chain_id, round_id)
);
create index if not exists rounds_open_idx on rounds(chain_id, outcome, lock_time);

create table if not exists round_bets (
  id            bigserial primary key,
  chain_id      integer not null,
  round_id      text not null,
  account       text not null,
  is_up         boolean not null,
  amount        numeric not null,
  block_number  bigint not null,
  block_time    timestamptz,
  tx_hash       text not null,
  log_index     integer not null,
  unique (chain_id, tx_hash, log_index)
);
create index if not exists round_bets_account_idx on round_bets(account, block_number desc);
create index if not exists round_bets_round_idx on round_bets(chain_id, round_id);

create table if not exists round_claims (
  id            bigserial primary key,
  chain_id      integer not null,
  round_id      text not null,
  account       text not null,
  amount        numeric not null,
  block_number  bigint not null,
  block_time    timestamptz,
  tx_hash       text not null,
  log_index     integer not null,
  unique (chain_id, tx_hash, log_index)
);
create index if not exists round_claims_account_idx on round_claims(account, block_number desc);
