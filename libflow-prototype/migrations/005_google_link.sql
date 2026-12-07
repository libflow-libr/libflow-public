ALTER TABLE oauth_flows
    ADD COLUMN link_session_hash text REFERENCES sessions(token_hash) ON DELETE CASCADE;

CREATE INDEX oauth_flows_link_session_idx
    ON oauth_flows(link_session_hash) WHERE link_session_hash IS NOT NULL;
