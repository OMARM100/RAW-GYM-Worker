/*
 * RAW GYM Gist Sync Worker
 * Required Cloudflare Secrets:
 * GITHUB_TOKEN
 * DASHBOARD_KEY
 */

const GIST_ID = '99939e51f40b0f31525a2bc83850bfa8';
const GITHUB_API = 'https://api.github.com/gists/' + GIST_ID;

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Dashboard-Key',
    'Access-Control-Max-Age': '86400',
    'Cache-Control': 'no-store'
  };
}

function jsonResponse(body, status) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: Object.assign({}, corsHeaders(), {
      'Content-Type': 'application/json; charset=utf-8'
    })
  });
}

function constantTimeEqual(a, b) {
  a = String(a || '');
  b = String(b || '');

  if (!a || !b || a.length !== b.length) return false;

  let mismatch = 0;

  for (let i = 0; i < a.length; i++) {
    mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }

  return mismatch === 0;
}

function normalizePayload(input) {
  if (
    !input ||
    typeof input !== 'object' ||
    !Array.isArray(input.packages)
  ) {
    throw new Error('Invalid data format: packages must be an array.');
  }

  if (input.packages.length > 40) {
    throw new Error('Too many packages.');
  }

  const whatsapp =
    input.whatsapp && typeof input.whatsapp === 'object'
      ? input.whatsapp
      : {};

  const social =
    input.social && typeof input.social === 'object'
      ? input.social
      : {};

  const cleanText = (value, max) =>
    String(value == null ? '' : value).slice(0, max);

  // PACKAGES
  const packages = input.packages.map((pkg, index) => {
    pkg = pkg && typeof pkg === 'object' ? pkg : {};

    const features = Array.isArray(pkg.features)
      ? pkg.features
          .slice(0, 30)
          .map((f) => cleanText(f, 300))
      : [];

    return {
      id: cleanText(pkg.id || ('pkg-' + (index + 1)), 80),
      label: cleanText(pkg.label, 120),
      title: cleanText(pkg.title, 180),
      price: cleanText(pkg.price, 50),
      period: cleanText(pkg.period, 100),
      featured: Boolean(pkg.featured),
      buttonText: cleanText(pkg.buttonText || 'احجز اشتراكك', 100),
      features
    };
  });

  // BRANCHES
  const rawBranches = Array.isArray(input.branches)
    ? input.branches
    : [];

  if (rawBranches.length > 40) {
    throw new Error('Too many branches.');
  }

  const branches = rawBranches.map((branch, index) => {
    branch = branch && typeof branch === 'object' ? branch : {};

    return {
      id: cleanText(branch.id || ('branch-' + (index + 1)), 80),
      name: cleanText(
        branch.name || branch.title || ('فرع ' + (index + 1)),
        180
      ),
      description: cleanText(branch.description, 1200),
      image: cleanText(branch.image || branch.imageUrl, 1800),
      mapsUrl: cleanText(
        branch.mapsUrl ||
        branch.mapUrl ||
        branch.locationUrl,
        1200
      ),
      phone: cleanText(
        branch.phone || branch.whatsappPhone,
        40
      ),
      whatsappMessage: cleanText(branch.whatsappMessage, 500)
    };
  });

  return {
    updatedAt: new Date().toISOString(),

    whatsapp: {
      phone: cleanText(whatsapp.phone, 30),
      defaultMessage: cleanText(whatsapp.defaultMessage, 500)
    },

    social: {
      instagram: cleanText(social.instagram, 500),
      facebook: cleanText(social.facebook, 500),
      tiktok: cleanText(social.tiktok, 500)
    },

    branches,
    packages
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // CORS PREFLIGHT
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: corsHeaders()
      });
    }

    // HEALTH CHECK
    if (
      request.method === 'GET' &&
      url.pathname === '/health'
    ) {
      return jsonResponse({
        ok: true,
        service: 'RAW GYM Sync',
        writeConfigured: Boolean(
          env.GITHUB_TOKEN && env.DASHBOARD_KEY
        )
      });
    }

    // VERIFY ADMIN KEY
    if (
      request.method === 'POST' &&
      url.pathname === '/verify'
    ) {
      if (!env.DASHBOARD_KEY) {
        return jsonResponse({
          ok: false,
          error: 'DASHBOARD_KEY is not configured.'
        }, 503);
      }

      const suppliedKey =
        request.headers.get('X-Dashboard-Key') || '';

      if (!constantTimeEqual(suppliedKey, env.DASHBOARD_KEY)) {
        return jsonResponse({
          ok: false,
          error: 'رمز الإدارة غير صحيح.'
        }, 401);
      }

      return jsonResponse({
        ok: true,
        authenticated: true
      });
    }

    // SAVE ENDPOINT
    if (
      request.method !== 'POST' ||
      url.pathname !== '/save'
    ) {
      return jsonResponse({
        ok: false,
        error: 'Not found.'
      }, 404);
    }

    if (!env.GITHUB_TOKEN || !env.DASHBOARD_KEY) {
      return jsonResponse({
        ok: false,
        error: 'Worker secrets are not configured.'
      }, 503);
    }

    // CHECK ADMIN KEY
    const suppliedKey =
      request.headers.get('X-Dashboard-Key') || '';

    if (!constantTimeEqual(suppliedKey, env.DASHBOARD_KEY)) {
      return jsonResponse({
        ok: false,
        error: 'Invalid dashboard access key.'
      }, 401);
    }

    // READ REQUEST
    let input;

    try {
      const rawBody = await request.text();

      if (rawBody.length > 150000) {
        return jsonResponse({
          ok: false,
          error: 'Payload is too large.'
        }, 413);
      }

      input = JSON.parse(rawBody);

    } catch (error) {
      return jsonResponse({
        ok: false,
        error: 'Invalid JSON request.'
      }, 400);
    }

    // NORMALIZE DATA
    let payload;

    try {
      payload = normalizePayload(input);

    } catch (error) {
      return jsonResponse({
        ok: false,
        error: error.message
      }, 400);
    }

    // UPDATE GITHUB GIST
    try {
      const githubResponse = await fetch(GITHUB_API, {
        method: 'PATCH',

        headers: {
          'Authorization': 'Bearer ' + env.GITHUB_TOKEN,
          'Accept': 'application/vnd.github+json',
          'Content-Type': 'application/json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'RAW-GYM-Control-Studio'
        },

        body: JSON.stringify({
          files: {
            'data.json': {
              content: JSON.stringify(payload, null, 2)
            }
          }
        })
      });

      const result = await githubResponse
        .json()
        .catch(() => ({}));

      if (!githubResponse.ok) {
        const message =
          result && result.message
            ? result.message
            : 'GitHub API returned ' + githubResponse.status;

        return jsonResponse({
          ok: false,
          error: message
        }, 502);
      }

      return jsonResponse({
        ok: true,
        updatedAt: payload.updatedAt,
        file: 'data.json',
        gistId: GIST_ID,
        branches: payload.branches.length,
        packages: payload.packages.length
      });

    } catch (error) {
      return jsonResponse({
        ok: false,
        error: 'Could not reach GitHub API.'
      }, 502);
    }
  }
};
