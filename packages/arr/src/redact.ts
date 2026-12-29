// DESIGN-049 D-01 — the credential redaction every @hnet/arr error uses. The rule itself lives in @hnet/redact, which
// every HTTP client package shares and which knows none of them.
export { REDACTED, SECRET_QUERY_PARAMS, redactSecrets, redactUrl } from '@hnet/redact';
