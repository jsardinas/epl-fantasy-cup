-- Place in the group after each finished qualifier week (week 1 = cups.qualifier_start).
-- Written by epl-fantasy-function's nightly sync from final results only; null until that
-- week finishes. The cup page compares the live place with the previous week's place.
alter table cup_groups add column if not exists week_1_place smallint;
alter table cup_groups add column if not exists week_2_place smallint;
alter table cup_groups add column if not exists week_3_place smallint;
