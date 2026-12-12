// Cloudflare Worker: verifies a Sentry issue webhook and turns `issue.created` into a workflow_dispatch of
// the auto-fix workflow, because Sentry can't authenticate to GitHub's API by itself.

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

// Runs on GITHUB_REF, never the default branch, so the run's cache writes can't reach main's release builds.
export function dispatchPayload(issue, ref) {
  return { ref, inputs: { short_id: issue.shortId, issue_id: String(issue.id) } };
}

async function dispatch(env, payload) {
  const url = `https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/${env.GITHUB_WORKFLOW}/dispatches`;
  const res = await fetch(url, {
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
    console.error(`workflow_dispatch failed: ${res.status} ${await res.text()}`);
  } else {
    console.log(`dispatched ${payload.inputs.short_id}`);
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
    ctx.waitUntil(dispatch(env, dispatchPayload(issue, env.GITHUB_REF)));
    return new Response('accepted', { status: 202 });
  },
};
