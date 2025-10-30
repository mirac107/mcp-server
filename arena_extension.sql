-- Extension to your existing Base Mini App x402 RLS policies
-- Add these tables and columns to your existing schema

-- Add battle_stats table for tracking player performance
CREATE TABLE IF NOT EXISTS battle_stats (
  id SERIAL PRIMARY KEY,
  user_address TEXT NOT NULL,
  match_id BIGINT NOT NULL,
  stats JSONB NOT NULL,
  result TEXT CHECK (result IN ('win', 'loss', 'draw')) NOT NULL,
  created_at TIMESTAMP DEFAULT NOW()
);

-- Enable RLS for battle_stats
ALTER TABLE battle_stats ENABLE ROW LEVEL SECURITY;

-- Create policies for battle_stats
CREATE POLICY "battle_stats_by_owner" ON battle_stats 
  FOR SELECT USING (lower(user_address) = lower(auth.jwt()->>'sub'));

CREATE POLICY "battle_stats_insert_owner" ON battle_stats 
  FOR INSERT WITH CHECK (lower(user_address) = lower(auth.jwt()->>'sub'));

CREATE POLICY "battle_stats_update_owner" ON battle_stats 
  FOR UPDATE USING (lower(user_address) = lower(auth.jwt()->>'sub'));

-- Add additional columns to existing replays table
ALTER TABLE replays ADD COLUMN IF NOT EXISTS ticket_id TEXT;
ALTER TABLE replays ADD COLUMN IF NOT EXISTS player1_address TEXT;
ALTER TABLE replays ADD COLUMN IF NOT EXISTS player2_address TEXT;
ALTER TABLE replays ADD COLUMN IF NOT EXISTS match_data JSONB;

-- Update replays policies to include new columns
DROP POLICY IF EXISTS replays_public_read ON replays;
CREATE POLICY "replays_public_read" ON replays FOR SELECT USING (true);

-- Create indexes for better performance
CREATE INDEX IF NOT EXISTS idx_battle_stats_user ON battle_stats(user_address);
CREATE INDEX IF NOT EXISTS idx_battle_stats_match ON battle_stats(match_id);
CREATE INDEX IF NOT EXISTS idx_replays_winner ON replays(winner_address);
CREATE INDEX IF NOT EXISTS idx_replays_ticket ON replays(ticket_id);
CREATE INDEX IF NOT EXISTS idx_replays_player1 ON replays(player1_address);
CREATE INDEX IF NOT EXISTS idx_replays_player2 ON replays(player2_address);
