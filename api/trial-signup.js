// =============================================================================
// Vercel Serverless Function: /api/trial-signup.js
// Private direct 14-day free trial signup — NO AI involved, passwords are
// NEVER sent to any AI model and NEVER logged or echoed back.
//
// Required Environment Variables (set in Vercel Project Settings -> Env Vars):
//   - SUPABASE_URL
//   - SUPABASE_SERVICE_ROLE_KEY   (NEVER expose this in browser/frontend code!)
// =============================================================================

const TRIAL_DAYS = 14;
const FREE_MAX_STUDENTS = 5;
const SIGNUP_LIMIT_WINDOW_MS = 60 * 60 * 1000;
const SIGNUP_LIMIT_MAX_PER_IP = 5;

const signupBuckets = new Map();

function getClientIp(req) {
  const fwd = req.headers?.['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function isRateLimited(key) {
  const now = Date.now();
  const recent = (signupBuckets.get(key) || []).filter(
    (ts) => now - ts < SIGNUP_LIMIT_WINDOW_MS
  );
  if (recent.length >= SIGNUP_LIMIT_MAX_PER_IP) {
    signupBuckets.set(key, recent);
    return true;
  }
  recent.push(now);
  signupBuckets.set(key, recent);
  return false;
}

function isSameOriginAllowed(req) {
  const origin = req.headers?.origin;
  if (!origin) return true;
  const rawHost = req.headers?.['x-forwarded-host'] || req.headers?.host;
  const host = typeof rawHost === 'string' ? rawHost.split(',')[0].trim() : '';
  if (!host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function parseJsonBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body);
    } catch {
      return null;
    }
  }
  return null;
}

function formatPakistanWhatsApp(rawPhone) {
  if (!rawPhone) return null;
  let digits = String(rawPhone).replace(/\D/g, '');
  if (!digits) return null;

  if (digits.startsWith('00')) {
    digits = digits.slice(2);
  }
  if (digits.startsWith('920') && digits.length >= 13) {
    digits = '92' + digits.slice(3);
  } else if (digits.startsWith('0') && digits.length === 11) {
    digits = '92' + digits.slice(1);
  } else if (digits.startsWith('3') && digits.length === 10) {
    digits = '92' + digits;
  }

  if (!/^\d{10,15}$/.test(digits)) return null;
  return digits;
}

function isValidEmail(email) {
  if (typeof email !== 'string') return false;
  const trimmed = email.trim();
  if (trimmed.length < 5 || trimmed.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed);
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (!isSameOriginAllowed(req)) {
    return res.status(403).json({ error: 'Cross-origin requests are not allowed.' });
  }

  if (req.method === 'OPTIONS') {
    res.setHeader('Allow', 'POST, OPTIONS');
    return res.status(204).end();
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST, OPTIONS');
    return res.status(405).json({ error: 'Method not allowed. Use POST.' });
  }

  const body = parseJsonBody(req);
  if (!body) {
    return res.status(400).json({ error: 'Invalid request body.' });
  }

  const academyName = typeof body.academyName === 'string' ? body.academyName.trim() : '';
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const rawPhone = typeof body.whatsappNumber === 'string' ? body.whatsappNumber.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';

  if (academyName.length < 2 || academyName.length > 100) {
    return res.status(400).json({
      error: 'Please enter a valid academy name (2 to 100 characters).',
    });
  }

  if (!isValidEmail(email)) {
    return res.status(400).json({
      error: 'Please enter a valid email address so you can sign in and reset your password if needed.',
    });
  }

  const formattedPhone = formatPakistanWhatsApp(rawPhone);
  if (!formattedPhone) {
    return res.status(400).json({
      error: 'Please enter a valid Pakistani WhatsApp number (e.g. 03001234567 or +923001234567).',
    });
  }

  if (password.length < 8 || password.length > 100) {
    return res.status(400).json({
      error: 'Password must be between 8 and 100 characters.',
    });
  }

  const supabaseUrl = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

  if (!supabaseUrl || !serviceRoleKey) {
    return res.status(503).json({
      error:
        'Trial signup is not configured on the server yet. Please add SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in your server environment variables.',
    });
  }

  const clientIp = getClientIp(req);
  if (isRateLimited(clientIp)) {
    return res.status(429).json({
      error: 'Too many trial accounts created from this connection. Please try again later.',
    });
  }

  const trialExpiresAt = new Date(Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const adminHeaders = {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
    'Content-Type': 'application/json',
  };

  try {
    // Step A: Create Supabase Auth user (auto-confirmed for immediate access)
    const createUserRes = await fetch(`${supabaseUrl}/auth/v1/admin/users`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        email,
        password,
        email_confirm: true,
        user_metadata: {
          academy_name: academyName,
          owner_phone: formattedPhone,
        },
      }),
    });

    const userBody = await createUserRes.json().catch(() => ({}));
    if (!createUserRes.ok) {
      const rawMsg = userBody?.msg || userBody?.error_description || userBody?.message || '';
      if (createUserRes.status === 422 || /already|exists|registered/i.test(rawMsg)) {
        return res.status(409).json({
          error: 'An account with this email already exists. Please sign in or use Forgot Password.',
        });
      }
      return res.status(502).json({
        error: rawMsg || 'Could not create your account right now. Please try again.',
      });
    }

    const userId = userBody?.id;
    if (!userId) {
      return res.status(502).json({
        error: 'Account creation did not return a user ID. Please try again.',
      });
    }

    // Step B: Create matching academies profile with 14-day free trial limits
    const insertAcademyRes = await fetch(`${supabaseUrl}/rest/v1/academies`, {
      method: 'POST',
      headers: {
        ...adminHeaders,
        Prefer: 'return=representation',
      },
      body: JSON.stringify({
        id: userId,
        academy_name: academyName,
        owner_phone: formattedPhone,
        payment_details: '',
        trial_expires_at: trialExpiresAt,
        is_paid: false,
        max_students: FREE_MAX_STUDENTS,
      }),
    });

    if (!insertAcademyRes.ok) {
      const academyErr = await insertAcademyRes.json().catch(() => ({}));
      // Roll back auth user so no orphan login account remains
      await fetch(`${supabaseUrl}/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
        method: 'DELETE',
        headers: adminHeaders,
      }).catch(() => {});

      const errText =
        academyErr?.message ||
        academyErr?.details ||
        'Could not save your academy profile. Please make sure the database tables exist in Supabase.';
      return res.status(502).json({ error: errText });
    }

    // Never return the password back over the network
    return res.status(201).json({
      ok: true,
      email,
      academyName,
      trialExpiresAt,
      maxStudents: FREE_MAX_STUDENTS,
    });
  } catch {
    return res.status(502).json({
      error: 'Unable to reach the database server right now. Please try again in a moment.',
    });
  }
}
