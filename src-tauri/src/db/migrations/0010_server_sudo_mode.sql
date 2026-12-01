-- Add per-server privilege escalation configuration for non-root SSH accounts
ALTER TABLE servers ADD COLUMN sudo_mode TEXT NOT NULL DEFAULT 'auto' CHECK(sudo_mode IN ('auto', 'always', 'off'));
ALTER TABLE servers ADD COLUMN has_sudo_password INTEGER NOT NULL DEFAULT 0;
