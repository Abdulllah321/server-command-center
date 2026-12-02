-- Migration: Custom cloud path formatter & SQL dump format (.sql vs .sql.gz)
ALTER TABLE backup_schedules ADD COLUMN cloud_path_template TEXT NOT NULL DEFAULT '{root}/{server}/{datetime}';
ALTER TABLE backup_schedules ADD COLUMN dump_format TEXT NOT NULL DEFAULT 'sql';
