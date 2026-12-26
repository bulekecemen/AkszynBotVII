-- 012_broadcast_channel.sql : broadcast ke channel + header pengirim

ALTER TABLE broadcasts ADD COLUMN channel_target TEXT;
ALTER TABLE broadcasts ADD COLUMN sender TEXT;
ALTER TABLE broadcasts ADD COLUMN channel_sent INTEGER DEFAULT 0;
ALTER TABLE broadcasts ADD COLUMN channel_failed INTEGER DEFAULT 0;
