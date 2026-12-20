-- Migration 024: widget domain-allowlist fail-closed flag + owner
-- kill-switch.
--
-- allowlist_required is set at tenant creation going forward. When it
-- is 1 and allowed_domains is empty, widget token mint/chat are
-- refused (403) instead of the legacy allow-all, so a new tenant is
-- never embeddable from any origin by default. DEFAULT 0 keeps every
-- existing tenant (WagBreeze, the homepage widget, all legacy rows)
-- on exactly today's behaviour until an explicit backfill seeds its
-- domains and flips the flag — this migration alone changes nothing
-- for live embeds.
--
-- widget_paused is the owner kill-switch: when 1, mint/chat are
-- refused regardless of the allowlist (abuse response). Default 0.
-- Idempotent so a partially-applied/manual schema re-migrates safely.
ALTER TABLE widget_configs ADD COLUMN IF NOT EXISTS allowlist_required INTEGER NOT NULL DEFAULT 0;
ALTER TABLE widget_configs ADD COLUMN IF NOT EXISTS widget_paused INTEGER NOT NULL DEFAULT 0;
