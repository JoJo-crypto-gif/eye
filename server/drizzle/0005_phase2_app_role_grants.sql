GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  "auth_tokens",
  "user_totp",
  "user_passkeys",
  "user_recovery_codes",
  "webauthn_challenges",
  "rate_limit_buckets"
TO eye_clinic_app;
