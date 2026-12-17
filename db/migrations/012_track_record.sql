-- "Face value" is renamed "Track record": points the players each side received had scored
-- BEFORE the trade's week, computed once per trade (sync/lib/trade-track-record.ts).
-- Same columns as face_value_* (008); values are copied here, and 013 drops the old columns
-- once both projects use these.
alter table trades
  add column if not exists track_record_offered  integer,
  add column if not exists track_record_received integer,
  add column if not exists track_record_score    integer,
  add column if not exists track_record_favors   text check (track_record_favors in ('offered', 'received'));

update trades
   set track_record_offered = face_value_offered,
       track_record_received = face_value_received,
       track_record_score = face_value_score,
       track_record_favors = face_value_favors
 where face_value_score is not null and track_record_score is null;
