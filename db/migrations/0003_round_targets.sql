-- Target ("big move") rounds: 0 = UP/DOWN round, otherwise the move YES needs, in basis points of the start price.
alter table rounds add column if not exists target_bps integer not null default 0;
