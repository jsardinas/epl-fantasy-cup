-- Run only after both the site and epl-fantasy-function use the face_value_* columns (008).
alter table trades
  drop column if exists offered_points,
  drop column if exists received_points,
  drop column if exists fairness_score,
  drop column if exists favors;
