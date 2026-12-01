-- Migration: Backup lifecycle policies mirroring multi-server cloud orchestration
ALTER TABLE backup_schedules ADD COLUMN delete_local_after_upload INTEGER NOT NULL DEFAULT 0;
ALTER TABLE backup_schedules ADD COLUMN cloud_retention_count INTEGER NOT NULL DEFAULT 7;
ALTER TABLE backup_schedules ADD COLUMN organize_by_server_date INTEGER NOT NULL DEFAULT 1;
ALTER TABLE backup_schedules ADD COLUMN timezone TEXT NOT NULL DEFAULT 'UTC';
ALTER TABLE backup_schedules ADD COLUMN cloud_config_id TEXT;
