-- Guest pins share one summary PR comment per run; remember its GitHub comment id so later
-- guest pins edit it in place instead of posting a new bot comment each time.
ALTER TABLE runs ADD COLUMN guest_comment_id INTEGER;
