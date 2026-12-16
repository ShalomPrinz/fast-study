# Gateway client

`src/services/gateway.ts` is the app's single boundary to the desktop. Routes and payloads are owned by
`electron/gateway/`; this client knows only the transport. A route the app needs and the gateway lacks
is a gateway change, not a client one.

## Contract

- `createGateway({ baseUrl, token, fetch? })` returns `get<T>(path)`, `post<T>(path, body)`,
  `events(path, onEvent, signal)` and `health()` (`GET /health`, resolves on 2xx).
- Every request carries the per-device token as `Authorization: Bearer <token>` (`AUTH_HEADER`).
- A 2xx body is parsed as JSON; an empty one (204) resolves `undefined`.
- No retries and no caching: a caller decides what a failure means.

## Errors

Every failure throws a `GatewayError` with `code` and `params`, rendered by code; `message` is the body's
`error` prose ([ERROR-CODES.md](../../docs/ERROR-CODES.md#the-wire)), for logs only:

| Code                       | When                                                                    |
| -------------------------- | ----------------------------------------------------------------------- |
| the body's `code`          | a non-2xx with an `{ error, code, params }` body, as the services send  |
| `gateway_unauthorized`     | any 401: the token is unknown or revoked                                |
| `gateway_offline`          | the request or a stream failed in transit; `params.detail` holds why    |
| `gateway_bad_response`     | a non-2xx without a code, or a 2xx body that is not JSON; `params.status` |

An abort of `events`' signal, whatever its reason (`abort(reason)`, `AbortSignal.timeout()`), ends it
quietly, never as `gateway_offline`.

## Transport

- The WebView's origin is `https://localhost` (Capacitor's default `androidScheme`), so the gateway must
  be HTTPS (plain `http` is blocked as mixed content) and answer the CORS preflight that the
  `Authorization` header triggers.
- The WebView's own `fetch` rejects a self-signed certificate, so trusting the desktop's pinned cert
  needs a native HTTP path; the pairing work adds it.

## Events

`EventSource` cannot send the auth header, so `events` reads the SSE stream from a `fetch` body and
parses it itself (WHATWG framing, any line ending, events split across chunks). Each event reaches
`onEvent` as `{ event, data, id }` with `data` raw; the payload format is the route's. It resolves when
the stream ends or the signal aborts, and an unfinished trailing event is dropped. This needs the
WebView's own `fetch`, so Capacitor's `CapacitorHttp` patch stays off: it cannot stream a body.

## The fake

`src/services/fakeGateway.ts` is an in-memory `fetch` built from a `METHOD /path` route table, with
`json`, `failure` and `sse` response helpers. It answers 401 to a wrong token, 404 to an unknown route,
fails like an unreachable host while `offline` is set, and records every request. The shipped app never
imports it.
