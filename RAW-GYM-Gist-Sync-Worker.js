/*
 * RAW GYM Gist Sync Worker
 * Cloudflare Worker for securely publishing RAW GYM content.
 *
 * Required Cloudflare Secrets:
 *   GITHUB_TOKEN  - GitHub token with permission to update the target Gists
 *   DASHBOARD_KEY - private key used by the admin dashboard
 */

const GIST_ID = '99939e51f40b0f31525a2bc83850bfa8';
const GIST_API = 'https://api.github.com/gists/' + GIST_ID;

const TRANSLATIONS_GIST_ID = 'ea7a675c6204517430237b425c3c83b4';
const TRANSLATIONS_FILE = 'raw_gym_translations.json';
const TRANSLATIONS_GIST_API = 'https://api.github.com/gists/' + TRANSLATIONS_GIST_ID;

const MAX_DATA_BODY = 150000;
const MAX_TRANSLATIONS_BODY = 250000;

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

function isAuthorized(request, env) {
  return Boolean(
    env.DASHBOARD_KEY &&
    constantTimeEqual(
      request.headers.get('X-Dashboard-Key') || '',
      env.DASHBOARD_KEY
    )
  );
}

function githubHeaders(env) {
  return {
    'Authorization': 'Bearer ' + env.GITHUB_TOKEN,
    'Accept': 'application/vnd.github+json',
    'Content-Type': 'application/json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'RAW-GYM-Control-Studio'
  };
}

async function readGistFile(env, gistApi, fileName) {
  const response = await fetch(gistApi, {
    method: 'GET',
    headers: githubHeaders(env),
    cf: { cacheTtl: 0, cacheEverything: false }
  });

  const gist = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      gist && gist.message
        ? gist.message
        : 'GitHub Gist read failed: ' + response.status
    );
  }

  const file = gist && gist.files && gist.files[fileName];
  if (!file) throw new Error('Gist file not found: ' + fileName);

  let content = typeof file.content === 'string' ? file.content : '';
  if ((!content || file.truncated) && file.raw_url) {
    const rawResponse = await fetch(file.raw_url, { cache: 'no-store' });
    if (!rawResponse.ok) {
      throw new Error('Could not read raw Gist file: ' + rawResponse.status);
    }
    content = await rawResponse.text();
  }

  if (!content) throw new Error('Gist file is empty: ' + fileName);

  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch (error) {
    throw new Error('Translations file contains invalid JSON.');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Translations JSON root must be an object or array.');
  }

  return parsed;
}

async function writeGistFile(env, gistApi, fileName, content) {
  const response = await fetch(gistApi, {
    method: 'PATCH',
    headers: githubHeaders(env),
    body: JSON.stringify({
      files: {
        [fileName]: { content }
      }
    })
  });

  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      result && result.message
        ? result.message
        : 'GitHub Gist update failed: ' + response.status
    );
  }
  return result;
}

function cleanText(value, max) {
  return String(value == null ? '' : value).slice(0, max);
}

function normalizePayload(input) {
  if (!input || typeof input !== 'object' || !Array.isArray(input.packages)) {
    throw new Error('Invalid data format: packages must be an array.');
  }
  if (input.packages.length > 40) throw new Error('Too many packages.');

  const whatsapp = input.whatsapp && typeof input.whatsapp === 'object'
    ? input.whatsapp
    : {};
  const social = input.social && typeof input.social === 'object'
    ? input.social
    : {};

  const packages = input.packages.map((pkg, index) => {
    pkg = pkg && typeof pkg === 'object' ? pkg : {};
    const features = Array.isArray(pkg.features)
      ? pkg.features.slice(0, 30).map((feature) => cleanText(feature, 300))
      : [];

    return {
      id: cleanText(pkg.id || ('pkg-' + (index + 1)), 80),
      label: cleanText(pkg.label, 120),
      title: cleanText(pkg.title, 180),
      price: cleanText(pkg.price, 50),
      period: cleanText(pkg.period, 100),
      featured: Boolean(pkg.featured),
      buttonText: cleanText(pkg.buttonText, 100),
      features
    };
  });

  const rawBranches = Array.isArray(input.branches) ? input.branches : [];
  if (rawBranches.length > 40) throw new Error('Too many branches.');

  const branches = rawBranches.map((branch, index) => {
    branch = branch && typeof branch === 'object' ? branch : {};
    return {
      id: cleanText(branch.id || ('branch-' + (index + 1)), 80),
      name: cleanText(branch.name || branch.title, 180),
      description: cleanText(branch.description, 1200),
      image: cleanText(branch.image || branch.imageUrl, 1800),
      mapsUrl: cleanText(branch.mapsUrl || branch.mapUrl || branch.locationUrl, 1200),
      phone: cleanText(branch.phone || branch.whatsappPhone, 40),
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

async function readRequestJson(request, maxLength) {
  const rawBody = await request.text();
  if (rawBody.length > maxLength) throw new Error('Payload is too large.');
  try {
    return JSON.parse(rawBody);
  } catch (error) {
    throw new Error('Invalid JSON request.');
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    if (request.method === 'GET' && url.pathname === '/health') {
      return jsonResponse({
        ok: true,
        service: 'RAW GYM Sync',
        writeConfigured: Boolean(env.GITHUB_TOKEN && env.DASHBOARD_KEY),
        translationsConfigured: Boolean(
          env.GITHUB_TOKEN && env.DASHBOARD_KEY && TRANSLATIONS_GIST_ID
        )
      });
    }

    if (request.method === 'POST' && url.pathname === '/verify') {
      if (!env.DASHBOARD_KEY) {
        return jsonResponse({ ok: false, error: 'DASHBOARD_KEY is not configured.' }, 503);
      }
      if (!isAuthorized(request, env)) {
        return jsonResponse({ ok: false, error: 'رمز الإدارة غير صحيح.' }, 401);
      }
      return jsonResponse({ ok: true, authenticated: true });
    }

    if (request.method === 'GET' && url.pathname === '/translations') {
      if (!env.GITHUB_TOKEN || !env.DASHBOARD_KEY) {
        return jsonResponse({ ok: false, error: 'Worker secrets are not configured.' }, 503);
      }
      if (!isAuthorized(request, env)) {
        return jsonResponse({ ok: false, error: 'رمز الإدارة غير صحيح.' }, 401);
      }
      try {
        const translations = await readGistFile(
          env,
          TRANSLATIONS_GIST_API,
          TRANSLATIONS_FILE
        );
        return jsonResponse({
          ok: true,
          file: TRANSLATIONS_FILE,
          gistId: TRANSLATIONS_GIST_ID,
          translations
        });
      } catch (error) {
        return jsonResponse({ ok: false, error: error.message }, 502);
      }
    }

    if (request.method === 'POST' && url.pathname === '/save-translations') {
      if (!env.GITHUB_TOKEN || !env.DASHBOARD_KEY) {
        return jsonResponse({ ok: false, error: 'Worker secrets are not configured.' }, 503);
      }
      if (!isAuthorized(request, env)) {
        return jsonResponse({ ok: false, error: 'رمز الإدارة غير صحيح.' }, 401);
      }

      let input;
      try {
        input = await readRequestJson(request, MAX_TRANSLATIONS_BODY);
      } catch (error) {
        return jsonResponse({ ok: false, error: error.message }, 400);
      }

      const translations = input && input.translations;
      if (!translations || typeof translations !== 'object') {
        return jsonResponse({
          ok: false,
          error: 'Translations must be a JSON object or array.'
        }, 400);
      }

      const content = JSON.stringify(translations, null, 2);
      if (content.length > MAX_TRANSLATIONS_BODY) {
        return jsonResponse({ ok: false, error: 'Translations file is too large.' }, 413);
      }

      try {
        const gist = await writeGistFile(
          env,
          TRANSLATIONS_GIST_API,
          TRANSLATIONS_FILE,
          content
        );
        return jsonResponse({
          ok: true,
          updatedAt: new Date().toISOString(),
          file: TRANSLATIONS_FILE,
          gistId: TRANSLATIONS_GIST_ID,
          gistUrl: gist.html_url || null
        });
      } catch (error) {
        return jsonResponse({ ok: false, error: error.message }, 502);
      }
    }

    if (request.method !== 'POST' || url.pathname !== '/save') {
      return jsonResponse({ ok: false, error: 'Not found.' }, 404);
    }

    if (!env.GITHUB_TOKEN || !env.DASHBOARD_KEY) {
      return jsonResponse({ ok: false, error: 'Worker secrets are not configured.' }, 503);
    }
    if (!isAuthorized(request, env)) {
      return jsonResponse({ ok: false, error: 'رمز الإدارة غير صحيح.' }, 401);
    }

    let input;
    try {
      input = await readRequestJson(request, MAX_DATA_BODY);
    } catch (error) {
      return jsonResponse({ ok: false, error: error.message }, 400);
    }

    let payload;
    try {
      payload = normalizePayload(input);
    } catch (error) {
      return jsonResponse({ ok: false, error: error.message }, 400);
    }

    try {
      const gist = await writeGistFile(
        env,
        GIST_API,
        'data.json',
        JSON.stringify(payload, null, 2)
      );
      return jsonResponse({
        ok: true,
        updatedAt: payload.updatedAt,
        file: 'data.json',
        gistId: GIST_ID,
        gistUrl: gist.html_url || null,
        branches: payload.branches.length,
        packages: payload.packages.length
      });
    } catch (error) {
      return jsonResponse({ ok: false, error: error.message }, 502);
    }
  }
};