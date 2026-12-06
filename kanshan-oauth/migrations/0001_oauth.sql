CREATE TABLE oauth_flow (
  state_hash TEXT PRIMARY KEY,
  cookie_hash TEXT NOT NULL,
  port INTEGER NOT NULL,
  challenge TEXT NOT NULL,
  expires INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX oauth_flow_expiry ON oauth_flow(expires);
--> statement-breakpoint
CREATE TABLE oauth_grant (
  id INTEGER PRIMARY KEY,
  ticket_hash TEXT UNIQUE,
  challenge TEXT,
  session_hash TEXT UNIQUE,
  sealed_token TEXT NOT NULL,
  nickname TEXT NOT NULL,
  expires INTEGER NOT NULL,
  token_expires INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX oauth_grant_expiry ON oauth_grant(expires);
--> statement-breakpoint
CREATE TABLE oauth_throttle (
  bucket TEXT PRIMARY KEY,
  requests INTEGER NOT NULL,
  expires INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX oauth_throttle_expiry ON oauth_throttle(expires);
