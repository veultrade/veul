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
  status TEXT NOT NULL DEFAULT 'open',     -- open | claiming | claimed | cancelled (nonce spent without a claim)
  claiming_at INTEGER,                     -- unix seconds; a claim in flight (guards against double relays)
  recipient TEXT,                          -- lowercase; set when a claim is taken, kept once claimed
  claim_tx TEXT,                           -- lowercase; saved before the claim is broadcast, so it can be settled
  claimed_at INTEGER                       -- unix seconds
);
CREATE UNIQUE INDEX send_links_nonce ON send_links (contract, sender, nonce);
CREATE INDEX send_links_sender ON send_links (sender, created_at);
CREATE INDEX send_links_claimed ON send_links (claimed_at);

-- Every claim transaction the relayer signs (S1.4 review). Daily caps count these, not only successful claims, so
-- reverted claims cost the person who caused them their place in the cap, not Veul's gas budget.
CREATE TABLE send_relays (
  tx TEXT PRIMARY KEY,                     -- lowercase transaction hash
  link_id TEXT NOT NULL,
  sender TEXT NOT NULL,                    -- lowercase gift sender
  at INTEGER NOT NULL                      -- unix seconds
);
CREATE INDEX send_relays_at ON send_relays (at);
CREATE INDEX send_relays_sender ON send_relays (sender, at);
