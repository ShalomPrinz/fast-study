// Cloudflare Worker: verifies a Sentry issue webhook and turns `issue.created` into a GitHub
// repository_dispatch, because Sentry can't sign a request the way GitHub's API wants it authenticated.

const encoder = new TextEncoder();

// HMAC-SHA256 of the raw body, hex, as Sentry's `Sentry-Hook-Signature`; subtle.verify compares in constant time.
export async function verifySignature(rawBody, signatureHex, secret) {
  if (!signatureHex || !secret || !/^[0-9a-f]{64}$/i.test(signatureHex)) return false;
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  const signature = new Uint8Array(signatureHex.match(/../g).map((byte) => parseInt(byte, 16)));
  return crypto.subtle.verify('HMAC', key, signature, encoder.encode(rawBody));
}

// The issue fields the auto-fix workflow reads; repository_dispatch caps client_payload at 10 keys.
export function dispatchPayload(issue) {
  return {
    event_type: 'sentry-issue-created',
    client_payload: {
      short_id: issue.shortId,
      issue_id: issue.id,
      title: issue.title,
      culprit: issue.culprit,
      level: issue.level,
      url: issue.web_url || issue.permalink,
    },
  };
}

async function dispatch(env, payload) {
  const res = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}/dispatches`, {
    method: 'POST',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'fast-study-sentry-relay',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    console.error(`repository_dispatch failed: ${res.status} ${await res.text()}`);
  } else {
    console.log(`dispatched ${payload.client_payload.short_id}`);
  }
}

export default {
  async fetch(request, env, ctx) {
    if (request.method !== 'POST') return new Response('method not allowed', { status: 405 });

    const rawBody = await request.text();
    const signature = request.headers.get('sentry-hook-signature');
    if (!(await verifySignature(rawBody, signature, env.SENTRY_CLIENT_SECRET))) {
      return new Response('bad signature', { status: 401 });
    }

    let body;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return new Response('bad json', { status: 400 });
    }

    const issue = body?.data?.issue;
    const wanted =
      request.headers.get('sentry-hook-resource') === 'issue' &&
      body.action === 'created' &&
      issue?.project?.slug === env.SENTRY_PROJECT;
    if (!wanted) return new Response('ignored', { status: 200 });

    // Sentry counts a reply slower than 1s as a timeout, so the GitHub call runs after the reply.
    ctx.waitUntil(dispatch(env, dispatchPayload(issue)));
    return new Response('accepted', { status: 202 });
  },
};
