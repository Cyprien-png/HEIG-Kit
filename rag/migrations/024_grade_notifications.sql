-- Notifications of a new grade in GAPS (src/app/gradenotice.ts, docs/notifications.md), wanted by default like the others.
ALTER TABLE notification_prefs ADD COLUMN grades boolean NOT NULL DEFAULT true;
