-- Run only after both web/ and sync/ use the track_record_* columns (012).
alter table trades
  drop column if exists face_value_offered,
  drop column if exists face_value_received,
  drop column if exists face_value_score,
  drop column if exists face_value_favors;
