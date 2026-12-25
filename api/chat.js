// =============================================================================
// Vercel Serverless Function: /api/chat.js
// Powered by Google Gemini API (@google/genai Interactions API) + Supabase Admin
//
// Required Environment Variables (set in Vercel Project Settings -> Env Vars):
//   - GEMINI_API_KEY
//   - SUPABASE_URL
//   - SUPABASE_SERVICE_ROLE_KEY   (NEVER expose this in browser/frontend code!)
// =============================================================================
import { GoogleGenAI } from '@google/genai';

const MODEL_NAME = 'gemini-3.5-flash-lite';
const MAX_MESSAGE_LENGTH = 1000;
const MAX_HISTORY_ITEMS = 12;
const TRIAL_DAYS = 14;
const FREE_MAX_STUDENTS = 5;
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 18;
const SIGNUP_LIMIT_WINDOW_MS = 60 * 60 * 1000;
const SIGNUP_LIMIT_MAX_PER_IP = 5;

const requestBuckets = new Map();
const signupBuckets = new Map();

const SYSTEM_INSTRUCTION = `You are the 24/7 AI Onboarding & Support Assistant for EduFee PK — a mobile-first fee, attendance, and 1-click WhatsApp reminder web app built for Pakistani tuition academies, online Quran academies, and gyms.

Language & tone:
- Always be polite, concise, clear, and helpful.
- Reply in clear English by default. If the user writes in Roman Urdu (e.g., "bhai", "fees", "account banana hai", "kitne paise"), reply warmly in natural, easy-to-read Roman Urdu.

Key product facts (only state facts from this list):
- Free trial: 14 days free, up to 5 students, full access to fee reminders, digital fee receipts, and attendance/absent alerts. No credit card needed.
- Pro plan: Rs. 3,000/month for unlimited students, payable via JazzCash, EasyPaisa, or Raast.
- WhatsApp reminders & receipts: Zero API cost. Uses 1-click https://wa.me/ deep links that auto-format Pakistani numbers (e.g., 03001234567 -> 923001234567).
- Device & smartphone compatibility: Works smoothly on any Android phone, iPhone, tablet, or laptop browser. Can be added to the Home Screen directly like a mobile app (PWA) — no Play Store download required.
- Privacy: Each academy owner gets an isolated account protected by Supabase Row Level Security; owners only see their own students.

Founder / developer away notice (STRICT RULE):
- If the user asks to talk to the founder, developer, owner, admin, CEO, or a real human, always include this exact message:
"Our founder is currently in his university lectures/lab and will follow up personally on WhatsApp within a few hours. However, I can answer all your questions and set up your free 14-day trial account right now!"
(If the user is speaking Roman Urdu, you may add a brief friendly Roman Urdu line after that exact notice.)

Automatic 14-day trial account creation:
- When a user wants to start a free trial or create an account, ask ONLY for these 3 details:
  1. Academy Name (or Gym / Quran Academy name)
  2. WhatsApp Number (Pakistani number like 03001234567)
  3. Password (at least 8 characters)
- Do NOT ask for extra details like email, city, CNIC, or card info.
- Once the user has provided all 3 details, immediately call the \`create_trial_account\` tool.
- Never claim an account has been created unless the \`create_trial_account\` tool returns \`ok: true\`.
- When \`create_trial_account\` returns \`ok: true\`, clearly share their exact Login Email, their Password, and tell them to click "Go to Login" right below to sign in immediately for their 14-day free trial (up to 5 students).
- If \`create_trial_account\` returns an error, politely explain the exact reason and ask them to fix that detail (for example, pick an 8+ character password or a valid Pakistani WhatsApp number).`;

const TOOLS = [
  {
    type: 'function',
    name: 'create_trial_account',
    description:
      'Creates a live 14-day free trial EduFee PK account in Supabase Auth and the academies table. Call ONLY after the user has explicitly provided academyName, whatsappNumber, and password (at least 8 characters).',
    parameters: {
      type: 'object',
      properties: {
        academyName: {
          type: 'string',
          description: 'Name of the tuition academy, online Quran academy, or gym.',
        },
        whatsappNumber: {
          type: 'string',
          description: 'Owner Pakistani WhatsApp number (e.g. 03001234567).',
        },
        password: {
          type: 'string',
          description: 'Password chosen by the owner (minimum 8 characters).',
        },
      },
      required: ['academyName', 'whatsappNumber', 'password'],
    },
  },
];

function getClientIp(req) {
  const fwd = req.headers?.['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function isRateLimited(buckets, key, windowMs, maxHits) {
  const now = Date.now();
  const recent = (buckets.get(key) || []).filter((ts) => now - ts < windowMs);
  if (recent.length >= maxHits) {
    buckets.set(key, recent);
    return true;
  }
  recent.push(now);
  buckets.set(key, recent);
  return false;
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

async function createTrialAccountInSupabase(args, ip) {
  const supabaseUrl = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

  if (!supabaseUrl || !serviceRoleKey) {
    return {
      ok: false,
      error:
        'Automatic trial setup is temporarily unavailable because SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is not configured on the server yet.',
    };
  }

  const academyName = typeof args?.academyName === 'string' ? args.academyName.trim() : '';
  const rawPhone = typeof args?.whatsappNumber === 'string' ? args.whatsappNumber.trim() : '';
  const password = typeof args?.password === 'string' ? args.password : '';

  if (academyName.length < 2 || academyName.length > 100) {
    return {
      ok: false,
      error: 'Please provide a valid Academy Name between 2 and 100 characters.',
    };
  }

  const formattedPhone = formatPakistanWhatsApp(rawPhone);
  if (!formattedPhone) {
    return {
      ok: false,
      error:
        'Please provide a valid Pakistani WhatsApp number (for example: 03001234567 or +923001234567).',
    };
  }

  if (password.length < 8 || password.length > 100) {
    return {
      ok: false,
      error: 'Please choose a stronger password with at least 8 characters.',
    };
  }

  if (isRateLimited(signupBuckets, ip, SIGNUP_LIMIT_WINDOW_MS, SIGNUP_LIMIT_MAX_PER_IP)) {
    return {
      ok: false,
      error: 'Too many trial accounts created from this connection. Please try again later.',
    };
  }

  const loginEmail = `${formattedPhone}@edufee.pk`;
  const trialExpiresAt = new Date(Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000).toISOString();

  const adminHeaders = {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
    'Content-Type': 'application/json',
  };

  const createUserRes = await fetch(`${supabaseUrl}/auth/v1/admin/users`, {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({
      email: loginEmail,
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
      return {
        ok: false,
        error: `An account for ${loginEmail} already exists. Please sign in using the Login button or use a different WhatsApp number.`,
      };
    }
    return {
      ok: false,
      error: rawMsg || 'Could not create the login account in Supabase.',
    };
  }

  const userId = userBody?.id;
  if (!userId) {
    return { ok: false, error: 'Supabase did not return a user ID.' };
  }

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
    await fetch(`${supabaseUrl}/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
      method: 'DELETE',
      headers: adminHeaders,
    }).catch(() => {});

    return {
      ok: false,
      error:
        academyErr?.message ||
        academyErr?.details ||
        'Account creation was rolled back because the academy profile could not be saved.',
    };
  }

  return {
    ok: true,
    email: loginEmail,
    password,
    academyName,
    whatsappNumber: formattedPhone,
    trialExpiresAt,
    maxStudents: FREE_MAX_STUDENTS,
  };
}

function sanitizeHistory(rawHistory) {
  if (!Array.isArray(rawHistory)) return [];
  return rawHistory
    .slice(-MAX_HISTORY_ITEMS)
    .filter(
      (item) =>
        item &&
        (item.role === 'user' || item.role === 'model') &&
        typeof item.text === 'string' &&
        item.text.trim().length > 0
    )
    .map((item) => ({
      type: item.role === 'model' ? 'model_output' : 'user_input',
      content: [{ type: 'text', text: item.text.trim().slice(0, MAX_MESSAGE_LENGTH) }],
    }));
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

  const geminiApiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!geminiApiKey) {
    return res.status(503).json({
      error:
        'AI Assistant is not configured yet. Please add GEMINI_API_KEY to your server environment variables.',
    });
  }

  const clientIp = getClientIp(req);
  if (isRateLimited(requestBuckets, clientIp, RATE_LIMIT_WINDOW_MS, RATE_LIMIT_MAX_REQUESTS)) {
    return res.status(429).json({
      error: 'Too many messages sent quickly. Please wait a minute and try again.',
    });
  }

  const body = parseJsonBody(req);
  const message = typeof body?.message === 'string' ? body.message.trim() : '';

  if (!message) {
    return res.status(400).json({ error: 'Please enter a message.' });
  }
  if (message.length > MAX_MESSAGE_LENGTH) {
    return res.status(400).json({
      error: `Message is too long. Please keep it under ${MAX_MESSAGE_LENGTH} characters.`,
    });
  }

  const priorSteps = sanitizeHistory(body?.history);
  const currentInputStep = {
    type: 'user_input',
    content: [{ type: 'text', text: message }],
  };
  const conversationSteps = [...priorSteps, currentInputStep];

  const ai = new GoogleGenAI({
    apiKey: geminiApiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  try {
    const turn1 = await ai.interactions.create({
      model: MODEL_NAME,
      input: conversationSteps,
      system_instruction: SYSTEM_INSTRUCTION,
      tools: TOOLS,
      generation_config: { thinking_level: 'minimal' },
      store: false,
    });

    const functionCalls = (turn1.steps ?? []).filter((step) => step.type === 'function_call');

    if (functionCalls.length === 0) {
      const reply = (turn1.output_text || '').trim();
      return res.status(200).json({
        reply:
          reply ||
          'I am here to help with EduFee PK pricing, smartphone setup, WhatsApp reminders, or creating your free 14-day trial account.',
        accountCreated: null,
      });
    }

    let accountCreated = null;
    const resultSteps = [];

    for (const call of functionCalls) {
      let output;
      if (call.name === 'create_trial_account') {
        let parsedArgs = {};
        if (typeof call.arguments === 'string') {
          try {
            parsedArgs = JSON.parse(call.arguments);
          } catch {
            parsedArgs = {};
          }
        } else if (call.arguments && typeof call.arguments === 'object') {
          parsedArgs = call.arguments;
        }
        output = await createTrialAccountInSupabase(parsedArgs, clientIp);
        if (output.ok) {
          accountCreated = {
            email: output.email,
            academyName: output.academyName,
            trialExpiresAt: output.trialExpiresAt,
            maxStudents: output.maxStudents,
          };
        }
      } else {
        output = { ok: false, error: `Unsupported tool call: ${call.name}` };
      }

      resultSteps.push({
        type: 'function_result',
        call_id: call.id,
        name: call.name,
        result: JSON.stringify(output),
      });
    }

    let reply = '';
    try {
      const turn2 = await ai.interactions.create({
        model: MODEL_NAME,
        input: [...conversationSteps, ...(turn1.steps ?? []), ...resultSteps],
        system_instruction: SYSTEM_INSTRUCTION,
        tools: TOOLS,
        generation_config: { thinking_level: 'minimal' },
        store: false,
      });
      reply = (turn2.output_text || '').trim();
    } catch {
      reply = '';
    }

    if (!reply && accountCreated) {
      reply = `Your 14-day free trial for **${accountCreated.academyName}** is ready!\n\nLogin Email: \`${accountCreated.email}\`\nPassword: the password you just provided\nStudent Limit: ${accountCreated.maxStudents} students (14 days free)\n\nTap **Go to Login** below to sign in immediately.`;
    }

    return res.status(200).json({
      reply: reply || 'Done! Please let me know if you need anything else.',
      accountCreated,
    });
  } catch (err) {
    const status = err?.status || err?.statusCode || 502;
    const rawMsg = err?.message || 'Unable to reach Gemini right now.';
    if (status === 403 || status === 400 || /API_KEY_INVALID|PERMISSION_DENIED/i.test(rawMsg)) {
      return res.status(502).json({
        error:
          'The server Gemini API key appears invalid or lacks permission. Please verify GEMINI_API_KEY in Settings > Secrets (or Vercel Environment Variables).',
      });
    }
    if (status === 429 || /RESOURCE_EXHAUSTED/i.test(rawMsg)) {
      return res.status(429).json({
        error:
          'The AI Assistant has reached its free-tier rate limit temporarily. Please try again in a moment.',
      });
    }
    return res.status(502).json({
      error: 'The AI Assistant encountered an error. Please try again shortly.',
    });
  }
}
