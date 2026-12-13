alter table identity.sessions add column step_up_at timestamptz; -- last fresh authenticator code, for sensitive actions
