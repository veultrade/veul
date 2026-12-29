-- Veul Send links (session S1.2, 2026-12-28). One row per gift link. The claim key's private half is never stored:
-- it only lives in the link's #fragment. Without it, nothing in this table can move anyone's tokens.
CREATE TABLE send_links (
  id TEXT PRIMARY KEY,                     -- public id in the link path (10 base62 characters)
  contract TEXT NOT NULL,                  -- VeulSend address (lowercase) the sender signed for
  sender TEXT NOT NULL,                    -- lowercase
  token TEXT NOT NULL,                     -- lowercase, an allowlisted stock token
  amount TEXT NOT NULL,                    -- base units, decimal string (bigint)
  fee TEXT NOT NULL,                       -- base units, decimal string (bigint)
  nonce TEXT NOT NULL,                     -- Permit2 unordered nonce, decimal string
  deadline INTEGER NOT NULL,               -- unix seconds
  claim_key TEXT NOT NULL,                 -- lowercase address of the claim key (public half only)
  sender_sig TEXT NOT NULL,                -- the sender's Permit2 signature (useless without the claim key)
  from_name TEXT,                          -- shown on the gift card
  note TEXT,                               -- shown under the card
  created_at INTEGER NOT NULL,             -- unix seconds
  status TEXT NOT NULL DEFAULT 'open',     -- open | claiming | claimed
  claiming_at INTEGER,                     -- unix seconds; a claim in flight (guards against double relays)
  recipient TEXT,                          -- lowercase, once claimed
  claim_tx TEXT,                           -- lowercase, once claimed
  claimed_at INTEGER                       -- unix seconds
);
CREATE UNIQUE INDEX send_links_nonce ON send_links (contract, sender, nonce);
CREATE INDEX send_links_sender ON send_links (sender, created_at);
CREATE INDEX send_links_claimed ON send_links (claimed_at);
