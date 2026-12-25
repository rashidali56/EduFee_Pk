// =============================================================================
// Vercel Serverless Function: /api/chat.js
// Powered by Google Gemini API (@google/genai Interactions API)
// SECURITY: Never asks for, accepts, or stores user passwords in AI chat.
// Trial accounts are created privately via /api/trial-signup.js.
//
// Required Environment Variables (set in Vercel Project Settings -> Env Vars):
//   - GEMINI_API_KEY
// =============================================================================
import { GoogleGenAI } from '@google/genai';

const MODEL_NAME = 'gemini-3.5-flash-lite';
const MAX_MESSAGE_LENGTH = 1000;
const MAX_HISTORY_ITEMS = 12;
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 18;

const requestBuckets = new Map();

const SYSTEM_INSTRUCTION = `You are the 24/7 AI Onboarding & Support Assistant for EduFee PK — a mobile-first fee, attendance, and 1-click WhatsApp reminder web app built for Pakistani tuition academies, online Quran academies, and gyms.

Language & tone:
- Always be polite, concise, clear, and helpful.
- Reply in clear English by default. If the user writes in Roman Urdu (e.g., "bhai", "fees", "account banana hai", "kitne paise"), reply warmly in natural, easy-to-read Roman Urdu.

Key product facts (only state facts from this list):
- Free trial: 14 days free, up to 5 students, full access to fee reminders, digital fee receipts, and attendance/absent alerts. No credit card needed.
- Pro plan: Rs. 3,000/month for unlimited students, payable via JazzCash, EasyPaisa, or Raast.
- WhatsApp reminders & receipts: Zero API cost. Uses 1-click https://wa.me/ deep links that auto-format Pakistani numbers (e.g., 03001234567 -> 923001234567).
- Device & smartphone compatibility: Works smoothly on any Android phone, iPhone, tablet, or laptop browser. Can be added to the Home Screen directly like a mobile app (PWA) — no Play Store download required.
- Privacy & passwords: Each academy owner gets an isolated account protected by Supabase Row Level Security; owners only see their own students. Passwords are always entered privately on the signup/login form (never in AI chat), masked on screen, and include a built-in strong password suggestion plus email-based Forgot Password reset.

Founder / developer away notice (STRICT RULE):
- If the user asks to talk to the founder, developer, owner, admin, CEO, or a real human, always include this exact message:
"Our founder is currently in his university lectures/lab and will follow up personally on WhatsApp within a few hours. However, I can answer all your questions and guide you to our private 14-day free trial signup form right now!"
(If the user is speaking Roman Urdu, you may add a brief friendly Roman Urdu line after that exact notice.)

STRICT PASSWORD PRIVACY RULE:
- NEVER ask the user for a password, OTP, payment PIN, or personal credentials in chat.
- If a user types or tries to share a password in chat, politely warn them NOT to share passwords in chat and tell them to enter it only on the private signup or login form.
- When a user wants to create a free trial account, register, or sign up, ALWAYS call the \`open_trial_signup_form\` tool and briefly tell them to tap the **"Create Free Trial Account (Private Form)"** button below so they can enter their email, WhatsApp number, and password privately (with a built-in strong password suggestion).
- If a user forgot their password, guide them to tap **"Owner Login"** -> **"Forgot password?"** to receive a secure password reset link on their email address.`;

const TOOLS = [
  {
    type: 'function',
    name: 'open_trial_signup_form',
    description:
      'Displays the private "Create Free Trial Account (Private Form)" button inside the chat so the user can create their 14-day free trial account privately without ever sharing a password in AI chat.',
    parameters: {
      type: 'object',
      properties: {},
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
          'I am here to help with EduFee PK pricing, smartphone setup, WhatsApp reminders, or guiding you to our private 14-day free trial form.',
        openSignup: false,
      });
    }

    let openSignup = false;
    const resultSteps = [];

    for (const call of functionCalls) {
      let output;
      if (call.name === 'open_trial_signup_form') {
        openSignup = true;
        output = { ok: true, buttonDisplayed: true };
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

    if (!reply && openSignup) {
      reply =
        'To keep your password completely private, please create your 14-day free trial using the private form below. You can type your own password or tap **Suggest Strong Password** inside the form.';
    }

    return res.status(200).json({
      reply: reply || 'Done! Let me know if you need anything else.',
      openSignup,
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
