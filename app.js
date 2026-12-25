// =============================================================================
// 1. SUPABASE CONFIGURATION
// Paste your Project URL and anon (public) key from:
// Supabase Dashboard -> Project Settings -> API
// =============================================================================
const SUPABASE_URL = 'https://xufmlkbpwcxgaotirvdr.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inh1Zm1sa2Jwd2N4Z2FvdGlydmRyIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTgxOTQwOTcsImV4cCI6MjExMzc3MDA5N30.JJeJ3HRax69GtgdmbbrRB6XPSk8RYchm00BiUqL9zKI';

// Your EasyPaisa & support WhatsApp number shown on the
// 14-day trial lock screen and upgrade alerts.
const SUPPORT_PAYMENT_DISPLAY = '0334-3827683';
const SUPPORT_WHATSAPP_NUMBER = '03333080719';
const MONTHLY_PLAN_PKR = 3000;

// Detect whether the owner has replaced the default Supabase key strings above
function isSupabaseConfigured() {
  return (
    typeof SUPABASE_URL === 'string' &&
    typeof SUPABASE_ANON_KEY === 'string' &&
    SUPABASE_URL.startsWith('https://') &&
    !SUPABASE_URL.includes('YOUR-PROJECT-ID') &&
    SUPABASE_ANON_KEY.length > 20 &&
    !SUPABASE_ANON_KEY.includes('YOUR-SUPABASE-ANON-KEY')
  );
}

const supabaseClient =
  isSupabaseConfigured() && window.supabase && typeof window.supabase.createClient === 'function'
    ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true,
        },
      })
    : null;

// =============================================================================
// 2. APPLICATION STATE
// =============================================================================
const state = {
  session: null,
  academy: null,
  students: [],
  filter: 'all', // 'all' | 'unpaid' | 'paid' | 'absent'
  batchFilter: 'all',
  searchQuery: '',
  pendingDeleteId: null,
  lastReceiptText: '',
  deferredInstallPrompt: null,
  isInstalled: false,
  isIOS: false,
  chatOpen: false,
  chatBusy: false,
  chatHistory: [], // Array<{ role: 'user' | 'model', text: string, openSignup?: boolean }>
  isPasswordRecovery: false,
};

// =============================================================================
// 3. UTILITIES: SECURITY, FORMATTING & WHATSAPP DEEP LINKS
// =============================================================================

/**
 * Escape untrusted text before placing it into HTML template strings.
 */
function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Format Pakistani phone numbers to international WhatsApp digits format.
 * Examples:
 *   03001234567     -> 923001234567
 *   0300-1234567    -> 923001234567
 *   +92 300 1234567 -> 923001234567
 *   00923001234567  -> 923001234567
 *   9203001234567   -> 923001234567
 *   3001234567      -> 923001234567
 */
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

  // WhatsApp E.164 digits length validation (10 to 15 digits)
  if (!/^\d{10,15}$/.test(digits)) {
    return null;
  }
  return digits;
}

/**
 * Build a safe https://wa.me/ deep link with pre-filled encoded text.
 */
function buildWhatsAppUrl(rawPhone, message) {
  const formatted = formatPakistanWhatsApp(rawPhone);
  if (!formatted) return null;
  return `https://wa.me/${formatted}?text=${encodeURIComponent(String(message ?? ''))}`;
}

function formatPKR(amount) {
  const num = Number(amount) || 0;
  return `Rs. ${num.toLocaleString('en-PK')}`;
}

function formatShortDate(dateValue) {
  if (!dateValue) return '';
  const d = new Date(dateValue);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-PK', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function formatOrdinalDay(day) {
  const n = Number(day);
  if (!Number.isFinite(n) || n < 1 || n > 31) return 'Due';
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  const last = n % 10;
  if (last === 1) return `${n}st`;
  if (last === 2) return `${n}nd`;
  if (last === 3) return `${n}rd`;
  return `${n}th`;
}

function getTrialDaysRemaining(academy) {
  if (!academy || !academy.trial_expires_at) return 0;
  const diffMs = new Date(academy.trial_expires_at).getTime() - Date.now();
  return Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
}

function isTrialExpired(academy) {
  if (!academy) return false;
  return new Date() > new Date(academy.trial_expires_at) && academy.is_paid === false;
}

// =============================================================================
// 4. WHATSAPP MESSAGE BUILDERS
// =============================================================================

function buildFeeReminderMessage(student, academy) {
  const academyName = academy?.academy_name || 'Our Academy';
  const paymentDetails =
    academy?.payment_details && academy.payment_details.trim()
      ? academy.payment_details.trim()
      : 'JazzCash / EasyPaisa / Raast';
  const amount = Number(student.monthly_fee_pkr || 0).toLocaleString('en-PK');
  return `Assalam-o-Alaikum! Reminder from ${academyName}: Monthly fee of Rs. ${amount} for ${student.student_name} is due. Please pay via ${paymentDetails} or at the desk. Thank you!`;
}

function buildFeeReceiptMessage(student, academy, paidDate = new Date()) {
  const academyName = academy?.academy_name || 'Our Academy';
  const amount = Number(student.monthly_fee_pkr || 0).toLocaleString('en-PK');
  const dateText = formatShortDate(paidDate);
  const batchText = student.batch_name || 'General';
  return [
    `*Fee Receipt — ${academyName}*`,
    'Assalam-o-Alaikum! We have received the monthly fee.',
    '',
    `Student: ${student.student_name}`,
    `Batch: ${batchText}`,
    `Amount Paid: Rs. ${amount}`,
    'Status: Paid',
    `Date: ${dateText}`,
    '',
    'Thank you for your timely payment!',
  ].join('\n');
}

function buildAbsentAlertMessage(student, academy) {
  const academyName = academy?.academy_name || 'Our Academy';
  const todayText = formatShortDate(new Date());
  const batchText = student.batch_name ? ` (${student.batch_name})` : '';
  return `Assalam-o-Alaikum! Notice from ${academyName}: ${student.student_name}${batchText} is marked Absent today (${todayText}). Please let us know if everything is okay. Thank you!`;
}

function buildSupportUpgradeUrl(reasonText) {
  const academyLabel = state.academy?.academy_name ? ` for ${state.academy.academy_name}` : '';
  const emailLabel = state.session?.user?.email ? ` (${state.session.user.email})` : '';
  const message = `Assalam-o-Alaikum! I would like to activate EduFee PK Pro (Rs. ${MONTHLY_PLAN_PKR.toLocaleString('en-PK')}/month)${academyLabel}${emailLabel}. ${reasonText}`;
  return (
    buildWhatsAppUrl(SUPPORT_WHATSAPP_NUMBER, message) ||
    `https://wa.me/${formatPakistanWhatsApp('03000000000')}`
  );
}

// =============================================================================
// 5. DOM HELPERS, VIEWS, MODALS & TOASTS
// =============================================================================

const $ = (id) => document.getElementById(id);

const VIEWS = [
  'view-loading',
  'view-landing',
  'view-login',
  'view-signup',
  'view-forgot',
  'view-reset-password',
  'view-setup',
  'view-locked',
  'view-dashboard',
];

function showView(viewId) {
  for (const id of VIEWS) {
    const el = $(id);
    if (el) {
      el.classList.toggle('hidden', id !== viewId);
    }
  }

  // Show the floating 24/7 AI Assistant button on public views
  const allowChat =
    viewId === 'view-landing' ||
    viewId === 'view-login' ||
    viewId === 'view-signup' ||
    viewId === 'view-forgot';
  const fab = $('chat-fab');
  if (fab) {
    fab.classList.toggle('hidden', !allowChat || state.chatOpen);
  }
  if (!allowChat && state.chatOpen) {
    closeChatDrawer();
  }
}

function openModal(modalId) {
  const modal = $(modalId);
  if (!modal) return;
  modal.classList.remove('hidden');
  document.body.classList.add('overflow-hidden');
}

function closeModal(modalId) {
  const modal = $(modalId);
  if (!modal) return;
  modal.classList.add('hidden');
  const anyOpen = document.querySelector('[role="dialog"]:not(.hidden)');
  if (!anyOpen) {
    document.body.classList.remove('overflow-hidden');
  }
}

function showInlineError(elId, message) {
  const el = $(elId);
  if (!el) return;
  if (!message) {
    el.textContent = '';
    el.classList.add('hidden');
    return;
  }
  el.textContent = message;
  el.classList.remove('hidden');
}

function showToast(message, variant = 'success') {
  const container = $('toast-container');
  if (!container) return;

  const palette =
    variant === 'error'
      ? 'bg-red-800 text-white'
      : variant === 'warning'
        ? 'bg-amber-800 text-white'
        : 'bg-ink text-white';

  const toast = document.createElement('div');
  toast.className = `pointer-events-auto rounded-xl px-4 py-3 text-sm font-medium shadow-lg sheet-enter ${palette}`;
  toast.textContent = message;
  container.appendChild(toast);

  window.setTimeout(() => {
    toast.style.transition = 'opacity 180ms ease';
    toast.style.opacity = '0';
    window.setTimeout(() => toast.remove(), 200);
  }, 3200);
}

// =============================================================================
// 6. AUTHENTICATION & DATA LOADING
// =============================================================================

async function bootstrap() {
  initPWAInstall();
  initConnectivityListener();
  bindEvents();

  // Populate support links with configured WhatsApp number
  const loginWa = $('login-support-wa-link');
  if (loginWa) {
    loginWa.href =
      buildWhatsAppUrl(
        SUPPORT_WHATSAPP_NUMBER,
        'Assalam-o-Alaikum! I want to activate a 14-day EduFee PK trial account for my academy.'
      ) || '#';
  }

  if (!supabaseClient) {
    $('config-notice')?.classList.remove('hidden');
    showView('view-landing');
    return;
  }

  // Detect password recovery redirect links (both implicit hash and PKCE query params)
  const urlIndicatesRecovery =
    window.location.hash.includes('type=recovery') ||
    window.location.search.includes('type=recovery');

  supabaseClient.auth.onAuthStateChange((event, session) => {
    if (event === 'PASSWORD_RECOVERY') {
      state.isPasswordRecovery = true;
      state.session = session || state.session;
      showView('view-reset-password');
    } else if (session) {
      state.session = session;
    }
  });

  if (urlIndicatesRecovery) {
    state.isPasswordRecovery = true;
  }

  try {
    const {
      data: { session },
      error,
    } = await supabaseClient.auth.getSession();

    if (error) {
      throw error;
    }

    if (state.isPasswordRecovery) {
      state.session = session;
      showView('view-reset-password');
      return;
    }

    if (!session) {
      showView('view-landing');
      return;
    }

    state.session = session;
    await loadAcademyAndRoute();
  } catch (err) {
    console.error('Session initialization failed:', err);
    showInlineError('login-error', err?.message || 'Unable to connect to Supabase.');
    showView('view-login');
  }
}

// =============================================================================
// 6B. PASSWORD PRIVACY, STRENGTH METER & STRONG PASSWORD GENERATOR
// =============================================================================

function generateStrongPassword(length = 14) {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%&*?-_';
  const all = upper + lower + digits + symbols;

  const randomIndex = (max) => {
    const arr = new Uint32Array(1);
    const limit = Math.floor(0xffffffff / max) * max;
    let val;
    do {
      window.crypto.getRandomValues(arr);
      val = arr[0];
    } while (val >= limit);
    return val % max;
  };

  // Guarantee at least one character from each category
  const chars = [
    upper[randomIndex(upper.length)],
    lower[randomIndex(lower.length)],
    digits[randomIndex(digits.length)],
    symbols[randomIndex(symbols.length)],
  ];

  for (let i = chars.length; i < length; i += 1) {
    chars.push(all[randomIndex(all.length)]);
  }

  // Fisher-Yates shuffle
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randomIndex(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }

  return chars.join('');
}

function evaluatePasswordStrength(pwd) {
  const value = String(pwd || '');
  if (!value) {
    return {
      width: '0%',
      barClass: 'bg-line',
      label: 'Use 8+ characters with uppercase, lowercase, numbers, and a symbol.',
      textClass: 'text-muted',
    };
  }

  let score = 0;
  if (value.length >= 8) score += 1;
  if (value.length >= 12) score += 1;
  if (/[a-z]/.test(value) && /[A-Z]/.test(value)) score += 1;
  if (/\d/.test(value)) score += 1;
  if (/[^A-Za-z0-9]/.test(value)) score += 1;

  if (score <= 2 || value.length < 8) {
    return {
      width: '28%',
      barClass: 'bg-red-600',
      label: 'Weak — add more characters, numbers, or a symbol.',
      textClass: 'text-red-700',
    };
  }
  if (score === 3) {
    return {
      width: '55%',
      barClass: 'bg-amber-600',
      label: 'Fair — try mixing uppercase, numbers, and a symbol.',
      textClass: 'text-amber-800',
    };
  }
  if (score === 4) {
    return {
      width: '80%',
      barClass: 'bg-emerald-600',
      label: 'Strong password.',
      textClass: 'text-emeraldbrand',
    };
  }
  return {
    width: '100%',
    barClass: 'bg-emeraldbrand',
    label: 'Very strong password.',
    textClass: 'text-emeraldbrand font-medium',
  };
}

function updateStrengthMeter(password, prefix) {
  const bar = $(`${prefix}-bar`);
  const label = $(`${prefix}-label`);
  if (!bar || !label) return;
  const info = evaluatePasswordStrength(password);
  bar.style.width = info.width;
  bar.className = `h-full rounded-full transition-all duration-200 ${info.barClass}`;
  label.textContent = info.label;
  label.className = `mt-1 text-xs ${info.textClass}`;
}

function updateCopyPasswordBtnVisibility(inputId, visible) {
  document.querySelectorAll(`[data-copy-password="${inputId}"]`).forEach((btn) => {
    btn.classList.toggle('hidden', !visible);
  });
}

function resetPasswordMask(inputId) {
  const input = $(inputId);
  if (!input) return;
  input.type = 'password';
  document.querySelectorAll(`[data-toggle-password="${inputId}"]`).forEach((btn) => {
    btn.textContent = 'Show';
    btn.setAttribute('aria-label', 'Show password');
  });
}

function updateSignupWhatsAppPreview(raw) {
  const preview = $('signup-whatsapp-preview');
  if (!preview) return;
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    preview.textContent = 'Auto-formats Pakistani numbers (e.g. 03001234567 to 923001234567).';
    preview.className = 'mt-1 text-xs text-muted';
    return;
  }
  const formatted = formatPakistanWhatsApp(trimmed);
  if (formatted) {
    preview.textContent = `Valid WhatsApp number: +${formatted}`;
    preview.className = 'mt-1 text-xs text-emeraldbrand font-medium';
  } else {
    preview.textContent = 'Enter a valid Pakistani WhatsApp number (e.g. 03001234567).';
    preview.className = 'mt-1 text-xs text-red-700';
  }
}

async function handleSignupSubmit(event) {
  event.preventDefault();
  showInlineError('signup-error', '');

  const academyName = $('signup-academy-name').value.trim();
  const email = $('signup-email').value.trim().toLowerCase();
  const whatsappNumber = $('signup-whatsapp').value.trim();
  const password = $('signup-password').value;
  const confirmPassword = $('signup-password-confirm').value;

  if (academyName.length < 2) {
    showInlineError('signup-error', 'Please enter your academy, Quran center, or gym name.');
    return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    showInlineError(
      'signup-error',
      'Please enter a valid email address so you can reset your password if needed.'
    );
    return;
  }
  if (!formatPakistanWhatsApp(whatsappNumber)) {
    showInlineError(
      'signup-error',
      'Please enter a valid Pakistani WhatsApp number (e.g. 03001234567).'
    );
    return;
  }
  if (password.length < 8) {
    showInlineError('signup-error', 'Password must be at least 8 characters long.');
    return;
  }
  if (password !== confirmPassword) {
    showInlineError('signup-error', 'Passwords do not match. Please re-enter carefully.');
    return;
  }

  const submitBtn = $('signup-submit-btn');
  submitBtn.disabled = true;
  submitBtn.textContent = 'Creating account...';

  try {
    const res = await fetch('/api/trial-signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        academyName,
        email,
        whatsappNumber,
        password,
      }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error || `Could not create your trial account (HTTP ${res.status}).`);
    }

    // Clear password fields from the DOM immediately
    $('signup-password').value = '';
    $('signup-password-confirm').value = '';
    resetPasswordMask('signup-password');
    resetPasswordMask('signup-password-confirm');
    updateCopyPasswordBtnVisibility('signup-password', false);
    updateStrengthMeter('', 'signup-strength');

    // Attempt automatic sign-in into the new 14-day free trial dashboard
    if (supabaseClient) {
      const { data: loginData, error: loginError } = await supabaseClient.auth.signInWithPassword({
        email,
        password,
      });
      if (!loginError && loginData?.session) {
        state.session = loginData.session;
        showToast('Your 14-day free trial is ready. Welcome to EduFee PK!');
        await loadAcademyAndRoute();
        return;
      }
    }

    // Fallback: route to login with email pre-filled
    const loginEmailInput = $('login-email');
    if (loginEmailInput) loginEmailInput.value = email;
    showView('view-login');
    showToast('Account created! Please sign in with your password.');
  } catch (err) {
    showInlineError('signup-error', err?.message || 'Could not create your account right now.');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Create Free Trial Account';
  }
}

async function handleForgotSubmit(event) {
  event.preventDefault();
  showInlineError('forgot-error', '');
  $('forgot-success')?.classList.add('hidden');

  if (!supabaseClient) {
    showInlineError('forgot-error', 'Supabase is not configured yet.');
    return;
  }

  const email = $('forgot-email').value.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    showInlineError('forgot-error', 'Please enter a valid account email address.');
    return;
  }

  const submitBtn = $('forgot-submit-btn');
  submitBtn.disabled = true;
  submitBtn.textContent = 'Sending link...';

  try {
    const redirectTo = window.location.origin;
    const { error } = await supabaseClient.auth.resetPasswordForEmail(email, { redirectTo });
    if (error) throw error;

    $('forgot-success-text').textContent =
      `If an account exists for ${email}, a password reset link has been sent. Please check your inbox (and Spam/Junk folder).`;
    $('forgot-success')?.classList.remove('hidden');
    showToast('Password reset link requested.');
  } catch (err) {
    showInlineError(
      'forgot-error',
      err?.message || 'Could not send reset email right now. Please try again later.'
    );
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Send Reset Link';
  }
}

async function handleResetPasswordSubmit(event) {
  event.preventDefault();
  showInlineError('reset-password-error', '');

  if (!supabaseClient) {
    showInlineError('reset-password-error', 'Supabase is not configured yet.');
    return;
  }

  const newPassword = $('reset-new-password').value;
  const confirmPassword = $('reset-confirm-password').value;

  if (newPassword.length < 8) {
    showInlineError('reset-password-error', 'New password must be at least 8 characters long.');
    return;
  }
  if (newPassword !== confirmPassword) {
    showInlineError('reset-password-error', 'Passwords do not match.');
    return;
  }

  const submitBtn = $('reset-password-submit-btn');
  submitBtn.disabled = true;
  submitBtn.textContent = 'Saving...';

  try {
    const { error } = await supabaseClient.auth.updateUser({ password: newPassword });
    if (error) throw error;

    state.isPasswordRecovery = false;
    $('reset-new-password').value = '';
    $('reset-confirm-password').value = '';
    resetPasswordMask('reset-new-password');
    resetPasswordMask('reset-confirm-password');
    updateCopyPasswordBtnVisibility('reset-new-password', false);
    updateStrengthMeter('', 'reset-strength');

    // Clean recovery hash/query from URL bar
    window.history.replaceState({}, document.title, window.location.pathname);

    showToast('Password updated successfully!');
    const {
      data: { session },
    } = await supabaseClient.auth.getSession();
    if (session) {
      state.session = session;
      await loadAcademyAndRoute();
    } else {
      showView('view-login');
    }
  } catch (err) {
    showInlineError(
      'reset-password-error',
      err?.message || 'Reset link may have expired. Please request a new reset link.'
    );
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Save New Password';
  }
}

async function handleChangePasswordSubmit(event) {
  event.preventDefault();
  showInlineError('change-password-error', '');

  if (!supabaseClient) {
    showInlineError('change-password-error', 'Supabase is not configured.');
    return;
  }

  const newPassword = $('settings-new-password').value;
  const confirmPassword = $('settings-confirm-password').value;

  if (newPassword.length < 8) {
    showInlineError('change-password-error', 'New password must be at least 8 characters long.');
    return;
  }
  if (newPassword !== confirmPassword) {
    showInlineError('change-password-error', 'Passwords do not match.');
    return;
  }

  const submitBtn = $('change-password-submit-btn');
  submitBtn.disabled = true;
  submitBtn.textContent = 'Updating...';

  try {
    const { error } = await supabaseClient.auth.updateUser({ password: newPassword });
    if (error) throw error;

    $('settings-new-password').value = '';
    $('settings-confirm-password').value = '';
    resetPasswordMask('settings-new-password');
    resetPasswordMask('settings-confirm-password');
    updateCopyPasswordBtnVisibility('settings-new-password', false);
    updateStrengthMeter('', 'settings-strength');
    showToast('Password updated successfully.');
  } catch (err) {
    showInlineError(
      'change-password-error',
      err?.message || 'Could not update your password. Please try again.'
    );
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Update Password';
  }
}

async function handleLoginSubmit(event) {
  event.preventDefault();
  showInlineError('login-error', '');

  if (!supabaseClient) {
    $('config-notice')?.classList.remove('hidden');
    showInlineError(
      'login-error',
      'Paste your SUPABASE_URL and SUPABASE_ANON_KEY at the top of app.js before signing in.'
    );
    return;
  }

  const email = $('login-email').value.trim();
  const password = $('login-password').value;

  if (!email || !password) {
    showInlineError('login-error', 'Please enter both your email address and password.');
    return;
  }

  const submitBtn = $('login-submit-btn');
  submitBtn.disabled = true;
  submitBtn.textContent = 'Signing in...';

  try {
    const { data, error } = await supabaseClient.auth.signInWithPassword({ email, password });
    if (error) throw error;

    state.session = data.session;
    $('login-password').value = '';
    await loadAcademyAndRoute();
  } catch (err) {
    showInlineError('login-error', err?.message || 'Invalid email or password.');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Sign In';
  }
}

async function handleSignOut() {
  if (supabaseClient) {
    await supabaseClient.auth.signOut().catch(() => {});
  }
  state.session = null;
  state.academy = null;
  state.students = [];
  state.filter = 'all';
  state.batchFilter = 'all';
  state.searchQuery = '';
  document.querySelectorAll('[role="dialog"]:not(.hidden)').forEach((m) => m.classList.add('hidden'));
  document.body.classList.remove('overflow-hidden');
  showView('view-landing');
}

async function loadAcademyAndRoute() {
  if (!supabaseClient || !state.session?.user) {
    showView('view-login');
    return;
  }

  showView('view-loading');

  try {
    const { data: academy, error } = await supabaseClient
      .from('academies')
      .select('*')
      .eq('id', state.session.user.id)
      .maybeSingle();

    if (error) throw error;

    if (!academy) {
      showView('view-setup');
      return;
    }

    state.academy = academy;

    // Enforce the 14-day free trial expiry lock screen
    if (isTrialExpired(academy)) {
      renderLockScreen(academy);
      showView('view-locked');
      return;
    }

    await fetchStudents();
    renderDashboard();
    showView('view-dashboard');
  } catch (err) {
    console.error('Failed to load academy:', err);
    showToast(err?.message || 'Could not load academy profile.', 'error');
    showView('view-login');
    showInlineError('login-error', err?.message || 'Could not load academy profile.');
  }
}

async function handleSetupSubmit(event) {
  event.preventDefault();
  showInlineError('setup-error', '');

  const academyName = $('setup-academy-name').value.trim();
  const ownerPhone = $('setup-owner-phone').value.trim();
  const paymentDetails = $('setup-payment-details').value.trim();

  if (!academyName || !ownerPhone) {
    showInlineError('setup-error', 'Academy name and owner WhatsApp number are required.');
    return;
  }

  const submitBtn = $('setup-submit-btn');
  submitBtn.disabled = true;
  submitBtn.textContent = 'Saving...';

  try {
    const { data, error } = await supabaseClient
      .from('academies')
      .insert({
        id: state.session.user.id,
        academy_name: academyName,
        owner_phone: ownerPhone,
        payment_details: paymentDetails,
      })
      .select('*')
      .single();

    if (error) throw error;

    state.academy = data;
    await fetchStudents();
    renderDashboard();
    showView('view-dashboard');
    showToast('Academy profile saved. Welcome to EduFee PK!');
  } catch (err) {
    showInlineError('setup-error', err?.message || 'Failed to save academy details.');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Save & Open Dashboard';
  }
}

async function fetchStudents() {
  const { data, error } = await supabaseClient
    .from('students')
    .select('*')
    .eq('academy_id', state.academy.id)
    .order('fee_status', { ascending: false }) // Unpaid appears first for faster follow-up
    .order('due_date', { ascending: true })
    .order('student_name', { ascending: true });

  if (error) throw error;
  state.students = Array.isArray(data) ? data : [];
}

// =============================================================================
// 7. RENDERING: LOCK SCREEN & DASHBOARD
// =============================================================================

function renderLockScreen(academy) {
  $('lock-academy-name').textContent = academy.academy_name || 'EduFee PK Account';
  $('lock-message').textContent = `Your 14-day free trial has ended. To unlock your student records and continue sending WhatsApp receipts, send Rs. ${MONTHLY_PLAN_PKR.toLocaleString('en-PK')}/month via JazzCash / EasyPaisa / Raast to ${SUPPORT_PAYMENT_DISPLAY} and send your screenshot on WhatsApp for instant activation.`;
  $('lock-expired-date').textContent = formatShortDate(academy.trial_expires_at) || 'Expired';
  $('lock-whatsapp-link').href = buildSupportUpgradeUrl(
    'My 14-day free trial has ended. Sharing my payment screenshot for instant activation.'
  );
}

function renderDashboard() {
  const academy = state.academy;
  if (!academy) return;

  // Academy heading & clean unboxed metadata line
  $('academy-name-heading').textContent = academy.academy_name;

  const metaParts = [];
  if (academy.owner_phone) metaParts.push(academy.owner_phone);
  if (academy.payment_details && academy.payment_details.trim()) {
    metaParts.push(academy.payment_details.trim());
  }
  if (academy.is_paid) {
    metaParts.push('Active plan');
  } else {
    const daysLeft = getTrialDaysRemaining(academy);
    metaParts.push(`Trial · ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'} left`);
  }

  $('academy-meta-line').innerHTML = metaParts
    .map((part) => `<span>${escapeHtml(part)}</span>`)
    .join('<span aria-hidden="true" class="text-line">·</span>');

  // Top summary KPI calculations
  const totalStudents = state.students.length;
  const maxStudents = Number(academy.max_students || 5);
  let collectedTotal = 0;
  let pendingTotal = 0;
  let paidCount = 0;
  let unpaidCount = 0;
  let presentCount = 0;

  for (const s of state.students) {
    const fee = Number(s.monthly_fee_pkr || 0);
    if (s.fee_status === 'Paid') {
      collectedTotal += fee;
      paidCount += 1;
    } else {
      pendingTotal += fee;
      unpaidCount += 1;
    }
    if (s.attendance_today === 'Present') {
      presentCount += 1;
    }
  }

  $('stat-total-students').textContent = String(totalStudents);
  $('stat-total-meta').textContent = academy.is_paid
    ? `${presentCount} present today`
    : `${totalStudents} of ${maxStudents} free trial · ${presentCount} present`;

  $('stat-collected-fees').textContent = formatPKR(collectedTotal);
  $('stat-collected-meta').textContent = `${paidCount} ${paidCount === 1 ? 'student' : 'students'} paid`;

  $('stat-pending-fees').textContent = formatPKR(pendingTotal);
  $('stat-pending-meta').textContent = `${unpaidCount} ${unpaidCount === 1 ? 'student' : 'students'} unpaid`;

  // Trial limit warning bar when unpaid and close to or at max_students
  const trialBar = $('trial-notice-bar');
  if (!academy.is_paid && totalStudents >= maxStudents) {
    const daysLeft = getTrialDaysRemaining(academy);
    $('trial-notice-text').textContent = `Free trial limit reached (${totalStudents}/${maxStudents} students · ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'} left). Upgrade to Rs. ${MONTHLY_PLAN_PKR.toLocaleString('en-PK')}/month to add more students.`;
    $('trial-upgrade-wa-link').href = buildSupportUpgradeUrl(
      `I have reached the ${maxStudents}-student free trial limit and want to upgrade.`
    );
    trialBar.classList.remove('hidden');
  } else {
    trialBar.classList.add('hidden');
  }

  // Dynamic batch dropdown filter
  const batchSelect = $('batch-filter');
  const uniqueBatches = Array.from(
    new Set(state.students.map((s) => (s.batch_name || '').trim()).filter(Boolean))
  ).sort((a, b) => a.localeCompare(b));

  if (uniqueBatches.length > 1) {
    const currentBatch = state.batchFilter;
    batchSelect.innerHTML =
      '<option value="all">All batches</option>' +
      uniqueBatches
        .map(
          (b) =>
            `<option value="${escapeHtml(b)}" ${currentBatch === b ? 'selected' : ''}>${escapeHtml(b)}</option>`
        )
        .join('');
    batchSelect.classList.remove('hidden');
  } else {
    state.batchFilter = 'all';
    batchSelect.classList.add('hidden');
  }

  // Update segmented filter tab active styling
  document.querySelectorAll('.filter-tab').forEach((btn) => {
    const isActive = btn.dataset.filter === state.filter;
    btn.setAttribute('aria-selected', String(isActive));
    btn.className = isActive
      ? 'filter-tab min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition bg-surface text-ink shadow-sm'
      : 'filter-tab min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition text-muted hover:text-ink';
  });

  renderStudentCards();
}

function getFilteredStudents() {
  const q = state.searchQuery.trim().toLowerCase();
  return state.students.filter((s) => {
    if (state.filter === 'unpaid' && s.fee_status !== 'Unpaid') return false;
    if (state.filter === 'paid' && s.fee_status !== 'Paid') return false;
    if (state.filter === 'absent' && s.attendance_today !== 'Absent') return false;
    if (state.batchFilter !== 'all' && (s.batch_name || '') !== state.batchFilter) return false;

    if (q) {
      const hay = `${s.student_name || ''} ${s.batch_name || ''} ${s.parent_whatsapp || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderStudentCards() {
  const grid = $('students-grid');
  const empty = $('students-empty');
  const list = getFilteredStudents();

  if (list.length === 0) {
    grid.innerHTML = '';
    empty.classList.remove('hidden');

    if (state.students.length === 0) {
      $('empty-title').textContent = 'No students added yet';
      $('empty-desc').textContent =
        'Add your first student with their parent WhatsApp number and monthly PKR fee to start sending 1-tap reminders.';
      $('empty-action-btn').textContent = 'Add First Student';
      $('empty-action-btn').dataset.action = 'add';
    } else {
      $('empty-title').textContent = 'No matching students';
      $('empty-desc').textContent = 'Try clearing your search term or switching the filter tab.';
      $('empty-action-btn').textContent = 'Clear Filters';
      $('empty-action-btn').dataset.action = 'clear-filters';
    }
    return;
  }

  empty.classList.add('hidden');
  grid.innerHTML = list.map((student) => buildStudentCardHtml(student)).join('');
}

function buildStudentCardHtml(student) {
  const isPaid = student.fee_status === 'Paid';
  const isPresent = student.attendance_today === 'Present';
  const idAttr = escapeHtml(student.id);
  const dueText = `Due ${formatOrdinalDay(student.due_date)}`;
  const batchText = escapeHtml(student.batch_name || 'General');
  const phoneDisplay = escapeHtml(student.parent_whatsapp || 'No number');

  const reminderUrl = buildWhatsAppUrl(
    student.parent_whatsapp,
    buildFeeReminderMessage(student, state.academy)
  );
  const absentUrl = buildWhatsAppUrl(
    student.parent_whatsapp,
    buildAbsentAlertMessage(student, state.academy)
  );
  const receiptUrl = buildWhatsAppUrl(
    student.parent_whatsapp,
    buildFeeReceiptMessage(student, state.academy, student.last_paid_at || new Date())
  );

  const feeStatusHtml = isPaid
    ? `<span class="inline-flex items-center gap-1 text-xs font-semibold text-emeraldbrand">
         <svg class="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true">
           <path d="m5 13 4 4L19 7" stroke-linecap="round" stroke-linejoin="round" />
         </svg>
         Paid
       </span>`
    : `<span class="inline-flex items-center gap-1 text-xs font-semibold text-amber-700">
         <svg class="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true">
           <circle cx="12" cy="12" r="9" />
           <path d="M12 7v5l3 2" stroke-linecap="round" stroke-linejoin="round" />
         </svg>
         Unpaid
       </span>`;

  const feeActionHtml = isPaid
    ? `
      <div class="flex flex-wrap items-center gap-2">
        ${
          receiptUrl
            ? `<a href="${escapeHtml(receiptUrl)}" target="_blank" rel="noopener noreferrer"
                  class="min-h-[44px] flex-1 min-w-[155px] px-3.5 py-2 rounded-xl border border-whatsapp/30 bg-whatsapp-soft text-whatsapp text-xs sm:text-sm font-semibold hover:bg-emerald-100/70 transition flex items-center justify-center gap-1.5 whitespace-nowrap">
                 <svg class="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                   <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z" stroke-linecap="round" stroke-linejoin="round" />
                 </svg>
                 <span>Resend Receipt</span>
               </a>`
            : `<button type="button" data-action="invalid-phone" class="min-h-[44px] flex-1 px-3.5 py-2 rounded-xl border border-line text-xs font-medium text-muted">Fix Phone Number</button>`
        }
        <button
          type="button"
          data-action="mark-unpaid"
          data-id="${idAttr}"
          class="min-h-[44px] px-3.5 py-2 rounded-xl border border-line bg-white text-xs font-medium text-muted hover:text-ink hover:bg-canvas transition whitespace-nowrap"
        >
          Mark Unpaid
        </button>
      </div>
    `
    : `
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <button
          type="button"
          data-action="mark-paid"
          data-id="${idAttr}"
          class="min-h-[44px] px-3.5 py-2 rounded-xl bg-emeraldbrand text-white text-xs sm:text-sm font-semibold hover:bg-emeraldbrand-hover active:scale-[0.99] transition flex items-center justify-center gap-1.5 whitespace-nowrap"
        >
          <svg class="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" aria-hidden="true">
            <path d="m5 13 4 4L19 7" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <span>Mark Paid &amp; Receipt</span>
        </button>
        ${
          reminderUrl
            ? `<a href="${escapeHtml(reminderUrl)}" target="_blank" rel="noopener noreferrer"
                  class="min-h-[44px] px-3.5 py-2 rounded-xl bg-whatsapp text-white text-xs sm:text-sm font-semibold hover:bg-whatsapp-hover active:scale-[0.99] transition flex items-center justify-center gap-1.5 whitespace-nowrap">
                 <svg class="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                   <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z" stroke-linecap="round" stroke-linejoin="round" />
                 </svg>
                 <span>Send Fee Reminder</span>
               </a>`
            : `<button type="button" data-action="invalid-phone" class="min-h-[44px] px-3.5 py-2 rounded-xl border border-line text-xs font-medium text-muted">Fix Phone Number</button>`
        }
      </div>
    `;

  const absentAlertHtml =
    !isPresent && absentUrl
      ? `<a href="${escapeHtml(absentUrl)}" target="_blank" rel="noopener noreferrer"
            class="min-h-[40px] px-3 py-1.5 rounded-xl border border-red-200 bg-red-50 text-red-800 text-xs font-semibold hover:bg-red-100 transition inline-flex items-center gap-1.5 whitespace-nowrap shrink-0">
           <svg class="h-3.5 w-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
             <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z" stroke-linecap="round" stroke-linejoin="round" />
           </svg>
           <span>Absent Alert</span>
         </a>`
      : '';

  const lastPaidMeta =
    isPaid && student.last_paid_at ? ` · Paid ${escapeHtml(formatShortDate(student.last_paid_at))}` : '';

  return `
    <article class="bg-surface border border-line rounded-2xl p-4 sm:p-5 flex flex-col gap-4">
      <!-- Top Info Row -->
      <div class="flex items-start justify-between gap-3">
        <div class="min-w-0">
          <h2 class="font-display text-base sm:text-lg font-semibold text-ink truncate">
            ${escapeHtml(student.student_name)}
          </h2>
          <p class="mt-0.5 text-xs text-muted flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <span>${batchText}</span>
            <span aria-hidden="true" class="text-line">·</span>
            <span>${escapeHtml(dueText)}</span>
            <span aria-hidden="true" class="text-line">·</span>
            <span class="font-mono">${phoneDisplay}</span>${lastPaidMeta}
          </p>
        </div>

        <div class="text-right shrink-0">
          <p class="font-display text-base sm:text-lg font-bold text-ink tabular-nums">
            ${escapeHtml(formatPKR(student.monthly_fee_pkr))}
          </p>
          <div class="mt-0.5 flex justify-end">${feeStatusHtml}</div>
        </div>
      </div>

      <!-- Attendance Toggle + Absent Alert -->
      <div class="pt-3 border-t border-line/80 flex flex-wrap items-center justify-between gap-2.5">
        <div class="flex items-center gap-2">
          <div class="inline-flex p-0.5 rounded-xl bg-canvas border border-line" role="group" aria-label="Attendance for ${escapeHtml(student.student_name)}">
            <button
              type="button"
              data-action="set-attendance"
              data-id="${idAttr}"
              data-value="Present"
              aria-pressed="${isPresent}"
              class="min-h-[38px] px-3 py-1 rounded-[10px] text-xs font-semibold transition whitespace-nowrap ${
                isPresent ? 'bg-emeraldbrand text-white' : 'text-muted hover:text-ink'
              }"
            >
              Present
            </button>
            <button
              type="button"
              data-action="set-attendance"
              data-id="${idAttr}"
              data-value="Absent"
              aria-pressed="${!isPresent}"
              class="min-h-[38px] px-3 py-1 rounded-[10px] text-xs font-semibold transition whitespace-nowrap ${
                !isPresent ? 'bg-red-700 text-white' : 'text-muted hover:text-ink'
              }"
            >
              Absent
            </button>
          </div>
          ${absentAlertHtml}
        </div>

        <div class="flex items-center gap-1">
          <button
            type="button"
            data-action="edit-student"
            data-id="${idAttr}"
            class="min-h-[40px] min-w-[40px] rounded-xl text-muted hover:text-ink hover:bg-canvas transition flex items-center justify-center"
            aria-label="Edit ${escapeHtml(student.student_name)}"
            title="Edit"
          >
            <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M12 20h9M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </button>
          <button
            type="button"
            data-action="delete-student"
            data-id="${idAttr}"
            class="min-h-[40px] min-w-[40px] rounded-xl text-muted hover:text-red-700 hover:bg-red-50 transition flex items-center justify-center"
            aria-label="Delete ${escapeHtml(student.student_name)}"
            title="Delete"
          >
            <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </button>
        </div>
      </div>

      <!-- Primary Fee & WhatsApp Actions -->
      ${feeActionHtml}
    </article>
  `;
}

// =============================================================================
// 8. CRUD HANDLERS (STUDENTS & ACADEMY SETTINGS)
// =============================================================================

function showUpgradeLimitModal(maxStudents) {
  $('upgrade-modal-text').textContent = `Your free trial allows up to ${maxStudents} students. Send Rs. ${MONTHLY_PLAN_PKR.toLocaleString('en-PK')}/month via JazzCash, EasyPaisa, or Raast to ${SUPPORT_PAYMENT_DISPLAY} to unlock unlimited students and keep sending WhatsApp receipts.`;
  $('upgrade-modal-wa-link').href = buildSupportUpgradeUrl(
    `I hit the ${maxStudents}-student limit on my free trial and want to upgrade to Pro.`
  );
  openModal('modal-upgrade');
}

function openAddStudentModal() {
  const maxStudents = Number(state.academy?.max_students || 5);
  if (state.academy?.is_paid === false && state.students.length >= maxStudents) {
    showUpgradeLimitModal(maxStudents);
    return;
  }

  showInlineError('student-form-error', '');
  $('student-modal-title').textContent = 'Add Student';
  $('student-submit-btn').textContent = 'Save Student';
  $('student-id').value = '';
  $('student-name').value = '';
  $('parent-whatsapp').value = '';
  $('batch-name').value = '';
  $('monthly-fee-pkr').value = '';
  $('due-date').value = '5';
  $('fee-status').value = 'Unpaid';
  $('attendance-today').value = 'Present';
  updateWhatsAppPreview('');
  openModal('modal-student');
}

function openEditStudentModal(studentId) {
  const student = state.students.find((s) => s.id === studentId);
  if (!student) return;

  showInlineError('student-form-error', '');
  $('student-modal-title').textContent = 'Edit Student';
  $('student-submit-btn').textContent = 'Update Student';
  $('student-id').value = student.id;
  $('student-name').value = student.student_name || '';
  $('parent-whatsapp').value = student.parent_whatsapp || '';
  $('batch-name').value = student.batch_name || '';
  $('monthly-fee-pkr').value = String(student.monthly_fee_pkr ?? 0);
  $('due-date').value = String(student.due_date ?? 5);
  $('fee-status').value = student.fee_status === 'Paid' ? 'Paid' : 'Unpaid';
  $('attendance-today').value = student.attendance_today === 'Absent' ? 'Absent' : 'Present';
  updateWhatsAppPreview(student.parent_whatsapp || '');
  openModal('modal-student');
}

function updateWhatsAppPreview(raw) {
  const preview = $('whatsapp-preview');
  if (!preview) return;
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    preview.textContent = 'Auto-formats Pakistani numbers (e.g. 03001234567 to 923001234567).';
    preview.className = 'mt-1 text-xs text-muted';
    return;
  }
  const formatted = formatPakistanWhatsApp(trimmed);
  if (formatted) {
    preview.textContent = `WhatsApp link ready: wa.me/${formatted}`;
    preview.className = 'mt-1 text-xs text-emeraldbrand font-medium';
  } else {
    preview.textContent = 'Enter a valid Pakistani WhatsApp number (e.g. 03001234567).';
    preview.className = 'mt-1 text-xs text-red-700';
  }
}

async function handleStudentFormSubmit(event) {
  event.preventDefault();
  showInlineError('student-form-error', '');

  const existingId = $('student-id').value.trim();
  const isEditing = Boolean(existingId);
  const maxStudents = Number(state.academy?.max_students || 5);

  if (!isEditing && state.academy?.is_paid === false && state.students.length >= maxStudents) {
    closeModal('modal-student');
    showUpgradeLimitModal(maxStudents);
    return;
  }

  const studentName = $('student-name').value.trim();
  const parentWhatsapp = $('parent-whatsapp').value.trim();
  const batchName = $('batch-name').value.trim() || 'General';
  const monthlyFee = Number.parseInt($('monthly-fee-pkr').value, 10);
  const dueDate = Number.parseInt($('due-date').value, 10);
  const feeStatus = $('fee-status').value === 'Paid' ? 'Paid' : 'Unpaid';
  const attendanceToday = $('attendance-today').value === 'Absent' ? 'Absent' : 'Present';

  if (!studentName) {
    showInlineError('student-form-error', 'Please enter the student name.');
    return;
  }
  if (!formatPakistanWhatsApp(parentWhatsapp)) {
    showInlineError(
      'student-form-error',
      'Please enter a valid Pakistani WhatsApp number (e.g. 03001234567).'
    );
    return;
  }
  if (!Number.isFinite(monthlyFee) || monthlyFee < 0) {
    showInlineError('student-form-error', 'Monthly fee must be 0 PKR or higher.');
    return;
  }
  if (!Number.isFinite(dueDate) || dueDate < 1 || dueDate > 31) {
    showInlineError('student-form-error', 'Due day must be between 1 and 31.');
    return;
  }

  const submitBtn = $('student-submit-btn');
  submitBtn.disabled = true;
  submitBtn.textContent = 'Saving...';

  try {
    if (isEditing) {
      const current = state.students.find((s) => s.id === existingId);
      const payload = {
        student_name: studentName,
        parent_whatsapp: parentWhatsapp,
        batch_name: batchName,
        monthly_fee_pkr: monthlyFee,
        due_date: dueDate,
        fee_status: feeStatus,
        attendance_today: attendanceToday,
        last_paid_at:
          feeStatus === 'Paid'
            ? current?.last_paid_at || new Date().toISOString()
            : current?.last_paid_at || null,
      };

      const { data, error } = await supabaseClient
        .from('students')
        .update(payload)
        .eq('id', existingId)
        .select('*')
        .single();

      if (error) throw error;

      const idx = state.students.findIndex((s) => s.id === existingId);
      if (idx !== -1) state.students[idx] = data;
      closeModal('modal-student');
      renderDashboard();
      showToast('Student updated.');
    } else {
      const payload = {
        academy_id: state.academy.id,
        student_name: studentName,
        parent_whatsapp: parentWhatsapp,
        batch_name: batchName,
        monthly_fee_pkr: monthlyFee,
        due_date: dueDate,
        fee_status: feeStatus,
        attendance_today: attendanceToday,
        last_paid_at: feeStatus === 'Paid' ? new Date().toISOString() : null,
      };

      const { data, error } = await supabaseClient
        .from('students')
        .insert(payload)
        .select('*')
        .single();

      if (error) throw error;

      state.students.unshift(data);
      closeModal('modal-student');
      renderDashboard();
      showToast(`${studentName} added.`);
    }
  } catch (err) {
    // Handle Step 1 database trigger limit error cleanly
    if (err?.code === 'P0001' || /limit reached/i.test(err?.message || '')) {
      closeModal('modal-student');
      showUpgradeLimitModal(maxStudents);
      return;
    }
    showInlineError('student-form-error', err?.message || 'Could not save student.');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = isEditing ? 'Update Student' : 'Save Student';
  }
}

async function handleMarkPaidAndReceipt(studentId) {
  const student = state.students.find((s) => s.id === studentId);
  if (!student) return;

  const paidAtIso = new Date().toISOString();

  try {
    const { data, error } = await supabaseClient
      .from('students')
      .update({ fee_status: 'Paid', last_paid_at: paidAtIso })
      .eq('id', studentId)
      .select('*')
      .single();

    if (error) throw error;

    const idx = state.students.findIndex((s) => s.id === studentId);
    if (idx !== -1) state.students[idx] = data;
    renderDashboard();

    // Open clean receipt dialog with a direct <a> WhatsApp link (never blocked by popup blockers)
    const receiptText = buildFeeReceiptMessage(data, state.academy, paidAtIso);
    state.lastReceiptText = receiptText;
    $('receipt-preview-text').textContent = receiptText;

    const waUrl = buildWhatsAppUrl(data.parent_whatsapp, receiptText);
    const waBtn = $('receipt-wa-link');
    if (waUrl) {
      waBtn.href = waUrl;
      waBtn.classList.remove('hidden');
    } else {
      waBtn.classList.add('hidden');
    }

    openModal('modal-receipt');
  } catch (err) {
    showToast(err?.message || 'Failed to update fee status.', 'error');
  }
}

async function handleMarkUnpaid(studentId) {
  const student = state.students.find((s) => s.id === studentId);
  if (!student) return;

  try {
    const { data, error } = await supabaseClient
      .from('students')
      .update({ fee_status: 'Unpaid' })
      .eq('id', studentId)
      .select('*')
      .single();

    if (error) throw error;

    const idx = state.students.findIndex((s) => s.id === studentId);
    if (idx !== -1) state.students[idx] = data;
    renderDashboard();
    showToast(`${student.student_name} marked as Unpaid.`);
  } catch (err) {
    showToast(err?.message || 'Failed to update fee status.', 'error');
  }
}

async function handleSetAttendance(studentId, statusValue) {
  const student = state.students.find((s) => s.id === studentId);
  if (!student || student.attendance_today === statusValue) return;

  const previous = student.attendance_today;
  student.attendance_today = statusValue;
  renderDashboard();

  try {
    const { error } = await supabaseClient
      .from('students')
      .update({ attendance_today: statusValue })
      .eq('id', studentId);

    if (error) throw error;
    showToast(`${student.student_name} marked ${statusValue}.`);
  } catch (err) {
    student.attendance_today = previous;
    renderDashboard();
    showToast(err?.message || 'Failed to update attendance.', 'error');
  }
}

function openDeleteModal(studentId) {
  const student = state.students.find((s) => s.id === studentId);
  if (!student) return;
  state.pendingDeleteId = studentId;
  $('delete-modal-desc').textContent = `Permanently delete ${student.student_name} from your student records?`;
  openModal('modal-delete');
}

async function confirmDeleteStudent() {
  const id = state.pendingDeleteId;
  if (!id) return;

  const btn = $('confirm-delete-btn');
  btn.disabled = true;
  btn.textContent = 'Deleting...';

  try {
    const { error } = await supabaseClient.from('students').delete().eq('id', id);
    if (error) throw error;

    state.students = state.students.filter((s) => s.id !== id);
    state.pendingDeleteId = null;
    closeModal('modal-delete');
    renderDashboard();
    showToast('Student deleted.');
  } catch (err) {
    showToast(err?.message || 'Failed to delete student.', 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Delete';
  }
}

function openSettingsModal() {
  if (!state.academy) return;
  showInlineError('settings-form-error', '');
  showInlineError('change-password-error', '');
  $('settings-academy-name').value = state.academy.academy_name || '';
  $('settings-owner-phone').value = state.academy.owner_phone || '';
  $('settings-payment-details').value = state.academy.payment_details || '';
  $('settings-new-password').value = '';
  $('settings-confirm-password').value = '';
  resetPasswordMask('settings-new-password');
  resetPasswordMask('settings-confirm-password');
  updateCopyPasswordBtnVisibility('settings-new-password', false);
  updateStrengthMeter('', 'settings-strength');

  if (state.academy.is_paid) {
    $('settings-plan-summary').textContent = 'Pro (Active · Unlimited students)';
  } else {
    const daysLeft = getTrialDaysRemaining(state.academy);
    const maxStudents = Number(state.academy.max_students || 5);
    $('settings-plan-summary').textContent = `Free Trial · ${daysLeft} days left · Max ${maxStudents} students`;
  }

  openModal('modal-settings');
}

async function handleSettingsSubmit(event) {
  event.preventDefault();
  showInlineError('settings-form-error', '');

  const academyName = $('settings-academy-name').value.trim();
  const ownerPhone = $('settings-owner-phone').value.trim();
  const paymentDetails = $('settings-payment-details').value.trim();

  if (!academyName || !ownerPhone) {
    showInlineError('settings-form-error', 'Academy name and owner phone are required.');
    return;
  }

  const submitBtn = $('settings-submit-btn');
  submitBtn.disabled = true;
  submitBtn.textContent = 'Saving...';

  try {
    const { data, error } = await supabaseClient
      .from('academies')
      .update({
        academy_name: academyName,
        owner_phone: ownerPhone,
        payment_details: paymentDetails,
      })
      .eq('id', state.academy.id)
      .select('*')
      .single();

    if (error) throw error;

    state.academy = data;
    closeModal('modal-settings');
    renderDashboard();
    showToast('Academy settings saved.');
  } catch (err) {
    showInlineError('settings-form-error', err?.message || 'Failed to save settings.');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Save Changes';
  }
}

async function handleCopyReceipt() {
  if (!state.lastReceiptText) return;
  try {
    await navigator.clipboard.writeText(state.lastReceiptText);
    showToast('Receipt copied to clipboard.');
  } catch {
    showToast('Could not copy automatically. Select the text above to copy.', 'warning');
  }
}

// =============================================================================
// 9. PWA INSTALL PROMPT, SERVICE WORKER & CONNECTIVITY
// =============================================================================

function initPWAInstall() {
  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  state.isInstalled = isStandalone;
  state.isIOS = /iphone|ipad|ipod/i.test(window.navigator.userAgent);

  // Register lightweight network-first service worker
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    });
  }

  const updateInstallButtons = () => {
    const shouldShow = !state.isInstalled && (Boolean(state.deferredInstallPrompt) || state.isIOS);
    document.querySelectorAll('[data-pwa-install-btn]').forEach((btn) => {
      btn.classList.toggle('hidden', !shouldShow);
    });
  };

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    state.deferredInstallPrompt = event;
    updateInstallButtons();
  });

  window.addEventListener('appinstalled', () => {
    state.isInstalled = true;
    state.deferredInstallPrompt = null;
    updateInstallButtons();
    showToast('EduFee PK added to your Home Screen.');
  });

  updateInstallButtons();
}

async function handleInstallClick() {
  if (state.deferredInstallPrompt) {
    await state.deferredInstallPrompt.prompt();
    const { outcome } = await state.deferredInstallPrompt.userChoice;
    if (outcome === 'accepted') {
      state.isInstalled = true;
      state.deferredInstallPrompt = null;
      document
        .querySelectorAll('[data-pwa-install-btn]')
        .forEach((btn) => btn.classList.add('hidden'));
    }
    return;
  }

  if (state.isIOS) {
    openModal('modal-ios-install');
  }
}

function initConnectivityListener() {
  const banner = $('offline-banner');
  const sync = () => {
    if (!banner) return;
    banner.classList.toggle('hidden', navigator.onLine);
  };
  window.addEventListener('online', () => {
    sync();
    showToast('Back online.');
  });
  window.addEventListener('offline', sync);
  sync();
}

// =============================================================================
// 10. EVENT WIRING
// =============================================================================

function bindEvents() {
  $('login-form')?.addEventListener('submit', handleLoginSubmit);
  $('signup-form')?.addEventListener('submit', handleSignupSubmit);
  $('forgot-form')?.addEventListener('submit', handleForgotSubmit);
  $('reset-password-form')?.addEventListener('submit', handleResetPasswordSubmit);
  $('change-password-form')?.addEventListener('submit', handleChangePasswordSubmit);
  $('setup-form')?.addEventListener('submit', handleSetupSubmit);
  $('student-form')?.addEventListener('submit', handleStudentFormSubmit);
  $('settings-form')?.addEventListener('submit', handleSettingsSubmit);

  // Reusable Show/Hide toggle for all password fields
  document.querySelectorAll('[data-toggle-password]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.dataset.togglePassword;
      const input = $(targetId);
      if (!input) return;
      const isHidden = input.type === 'password';
      input.type = isHidden ? 'text' : 'password';
      btn.textContent = isHidden ? 'Hide' : 'Show';
      btn.setAttribute('aria-label', isHidden ? 'Hide password' : 'Show password');
    });
  });

  // Built-in strong password suggestion (stays masked until user taps Show or Copy)
  document.querySelectorAll('[data-suggest-password]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.dataset.suggestPassword;
      const confirmId = btn.dataset.suggestConfirm;
      const strengthPrefix = btn.dataset.strengthPrefix;
      const input = $(targetId);
      if (!input) return;

      const suggested = generateStrongPassword(14);
      input.value = suggested;
      if (confirmId && $(confirmId)) {
        $(confirmId).value = suggested;
      }
      if (strengthPrefix) {
        updateStrengthMeter(suggested, strengthPrefix);
      }
      updateCopyPasswordBtnVisibility(targetId, true);
      showToast('Strong password filled! Tap Copy or Show to save it safely.');
    });
  });

  // Copy password helper
  document.querySelectorAll('[data-copy-password]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const targetId = btn.dataset.copyPassword;
      const input = $(targetId);
      if (!input || !input.value) return;
      try {
        await navigator.clipboard.writeText(input.value);
        showToast('Password copied to clipboard. Save it in a safe place.');
      } catch {
        showToast('Tap Show to view and copy your password manually.', 'warning');
      }
    });
  });

  // Live password strength meters
  [
    ['signup-password', 'signup-strength'],
    ['reset-new-password', 'reset-strength'],
    ['settings-new-password', 'settings-strength'],
  ].forEach(([inputId, prefix]) => {
    $(inputId)?.addEventListener('input', (event) => {
      updateStrengthMeter(event.target.value, prefix);
      updateCopyPasswordBtnVisibility(inputId, Boolean(event.target.value));
    });
  });

  $('signup-whatsapp')?.addEventListener('input', (event) => {
    updateSignupWhatsAppPreview(event.target.value);
  });

  document.querySelectorAll('[data-signout-btn]').forEach((btn) => {
    btn.addEventListener('click', handleSignOut);
  });

  document.querySelectorAll('[data-pwa-install-btn]').forEach((btn) => {
    btn.addEventListener('click', handleInstallClick);
  });

  $('check-activation-btn')?.addEventListener('click', loadAcademyAndRoute);
  $('open-add-student-btn')?.addEventListener('click', openAddStudentModal);
  $('open-settings-btn')?.addEventListener('click', openSettingsModal);
  $('footer-settings-btn')?.addEventListener('click', openSettingsModal);
  $('confirm-delete-btn')?.addEventListener('click', confirmDeleteStudent);
  $('copy-receipt-btn')?.addEventListener('click', handleCopyReceipt);

  $('refresh-data-btn')?.addEventListener('click', async () => {
    if (!supabaseClient || !state.academy) return;
    try {
      await loadAcademyAndRoute();
      showToast('Records refreshed.');
    } catch {
      showToast('Could not refresh records.', 'error');
    }
  });

  $('parent-whatsapp')?.addEventListener('input', (event) => {
    updateWhatsAppPreview(event.target.value);
  });

  $('search-input')?.addEventListener('input', (event) => {
    state.searchQuery = event.target.value;
    renderStudentCards();
  });

  $('batch-filter')?.addEventListener('change', (event) => {
    state.batchFilter = event.target.value;
    renderStudentCards();
  });

  $('filter-tabs')?.addEventListener('click', (event) => {
    const tab = event.target.closest('.filter-tab');
    if (!tab) return;
    state.filter = tab.dataset.filter || 'all';
    renderDashboard();
  });

  $('empty-action-btn')?.addEventListener('click', (event) => {
    if (event.currentTarget.dataset.action === 'clear-filters') {
      state.filter = 'all';
      state.batchFilter = 'all';
      state.searchQuery = '';
      $('search-input').value = '';
      renderDashboard();
    } else {
      openAddStudentModal();
    }
  });

  // Delegated actions inside student cards
  $('students-grid')?.addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-action]');
    if (!btn) return;

    const { action, id, value } = btn.dataset;
    if (action === 'mark-paid') handleMarkPaidAndReceipt(id);
    else if (action === 'mark-unpaid') handleMarkUnpaid(id);
    else if (action === 'set-attendance') handleSetAttendance(id, value);
    else if (action === 'edit-student') openEditStudentModal(id);
    else if (action === 'delete-student') openDeleteModal(id);
    else if (action === 'invalid-phone') {
      showToast('Edit the student to enter a valid Pakistani WhatsApp number.', 'warning');
    }
  });

  // Close buttons & backdrop dismissal for modals (ignore chat-drawer backdrop)
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
  });

  document.querySelectorAll('[role="dialog"]').forEach((dialog) => {
    if (dialog.id === 'chat-drawer') return;
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) {
        closeModal(dialog.id);
      }
    });
  });

  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (state.chatOpen) {
        closeChatDrawer();
      }
      document.querySelectorAll('[role="dialog"]:not(.hidden)').forEach((dialog) => {
        if (dialog.id !== 'chat-drawer') {
          closeModal(dialog.id);
        }
      });
    }
  });

  // Landing Page & Auth navigation events
  document.querySelectorAll('[data-goto-login]').forEach((btn) => {
    btn.addEventListener('click', () => {
      closeChatDrawer();
      showInlineError('login-error', '');
      showView('view-login');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });

  document.querySelectorAll('[data-goto-signup]').forEach((btn) => {
    btn.addEventListener('click', () => {
      closeChatDrawer();
      showInlineError('signup-error', '');
      showView('view-signup');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });

  document.querySelectorAll('[data-goto-forgot]').forEach((btn) => {
    btn.addEventListener('click', () => {
      closeChatDrawer();
      showInlineError('forgot-error', '');
      $('forgot-success')?.classList.add('hidden');
      const loginEmail = $('login-email')?.value.trim();
      if (loginEmail && $('forgot-email') && !$('forgot-email').value.trim()) {
        $('forgot-email').value = loginEmail;
      }
      showView('view-forgot');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });

  document.querySelectorAll('[data-goto-landing]').forEach((btn) => {
    btn.addEventListener('click', () => {
      showView('view-landing');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });

  document.querySelectorAll('[data-open-ai-chat]').forEach((btn) => {
    btn.addEventListener('click', () => openChatDrawer());
  });

  document.querySelectorAll('[data-open-ai-trial]').forEach((btn) => {
    btn.addEventListener('click', () => {
      closeChatDrawer();
      showView('view-signup');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });

  $('chat-fab')?.addEventListener('click', () => openChatDrawer());
  $('chat-close-btn')?.addEventListener('click', () => closeChatDrawer());
  $('chat-reset-btn')?.addEventListener('click', () => resetChatConversation());
  $('chat-form')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const input = $('chat-input');
    const text = input.value.trim();
    if (!text || state.chatBusy) return;
    input.value = '';
    sendChatMessage(text);
  });

  $('chat-quick-prompts')?.addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-quick-prompt]');
    if (!btn || state.chatBusy) return;
    sendChatMessage(btn.dataset.quickPrompt);
  });

  $('chat-messages')?.addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-chat-action]');
    if (!btn) return;
    const action = btn.dataset.chatAction;
    if (action === 'open-signup') {
      closeChatDrawer();
      showInlineError('signup-error', '');
      showView('view-signup');
      window.scrollTo({ top: 0, behavior: 'smooth' });
      $('signup-academy-name')?.focus();
    }
  });
}

// =============================================================================
// 11. 24/7 AI ONBOARDING & SUPPORT CHAT WIDGET (/api/chat)
// =============================================================================

function seedChatWelcome() {
  if (state.chatHistory.length > 0) return;
  state.chatHistory.push({
    role: 'model',
    text: 'Assalam-o-Alaikum! I am the EduFee PK assistant.\n\nAsk me anything about pricing, smartphone setup, or WhatsApp reminders in English or Roman Urdu.\n\nNote: For your privacy, never share your password in chat. Tap the button below to create your 14-day free trial privately.',
    openSignup: true,
  });
}

function openChatDrawer() {
  seedChatWelcome();
  state.chatOpen = true;
  $('chat-drawer')?.classList.remove('hidden');
  $('chat-fab')?.classList.add('hidden');
  $('chat-fab')?.setAttribute('aria-expanded', 'true');
  renderChatMessages();
  window.setTimeout(() => $('chat-input')?.focus(), 120);
}

function closeChatDrawer() {
  state.chatOpen = false;
  $('chat-drawer')?.classList.add('hidden');
  $('chat-fab')?.setAttribute('aria-expanded', 'false');
  const publicVisible =
    !$('view-landing')?.classList.contains('hidden') ||
    !$('view-login')?.classList.contains('hidden') ||
    !$('view-signup')?.classList.contains('hidden') ||
    !$('view-forgot')?.classList.contains('hidden');
  if (publicVisible) {
    $('chat-fab')?.classList.remove('hidden');
  }
}

function resetChatConversation() {
  state.chatHistory = [];
  state.chatBusy = false;
  seedChatWelcome();
  renderChatMessages();
}

/**
 * Safely format escaped AI text (supports **bold**, `code`, and newlines with zero XSS risk).
 */
function formatSafeChatText(rawText) {
  let safe = escapeHtml(rawText);
  safe = safe.replace(/\*\*([^*]+)\*\*/g, '<strong class="font-semibold">$1</strong>');
  safe = safe.replace(/`([^`]+)`/g, '<code class="font-mono text-[12px] bg-black/5 px-1 py-0.5 rounded">$1</code>');
  safe = safe.replace(/\n/g, '<br />');
  return safe;
}

function renderChatMessages() {
  const container = $('chat-messages');
  if (!container) return;

  const itemsHtml = state.chatHistory
    .map((msg) => {
      if (msg.role === 'user') {
        return `
          <div class="flex justify-end">
            <div class="max-w-[85%] rounded-2xl rounded-br-md bg-emeraldbrand text-white px-3.5 py-2.5 text-sm leading-relaxed">
              ${escapeHtml(msg.text).replace(/\n/g, '<br />')}
            </div>
          </div>
        `;
      }

      const signupCardHtml = msg.openSignup
        ? `
          <div class="mt-2.5 pt-2.5 border-t border-line">
            <button
              type="button"
              data-chat-action="open-signup"
              class="w-full min-h-[40px] px-3 py-2 rounded-xl bg-emeraldbrand text-white text-xs font-semibold hover:bg-emeraldbrand-hover transition"
            >
              Create Free Trial Account (Private Form)
            </button>
          </div>
        `
        : '';

      return `
        <div class="flex justify-start">
          <div class="max-w-[90%] rounded-2xl rounded-bl-md bg-surface border border-line text-ink px-3.5 py-2.5 text-sm leading-relaxed">
            <div>${formatSafeChatText(msg.text)}</div>
            ${signupCardHtml}
          </div>
        </div>
      `;
    })
    .join('');

  const typingHtml = state.chatBusy
    ? `
      <div class="flex justify-start">
        <div class="rounded-2xl rounded-bl-md bg-surface border border-line px-3.5 py-2.5 text-xs text-muted">
          Thinking...
        </div>
      </div>
    `
    : '';

  container.innerHTML = itemsHtml + typingHtml;
  container.scrollTop = container.scrollHeight;
}

async function sendChatMessage(text) {
  const cleanText = String(text || '').trim();
  if (!cleanText || state.chatBusy) return;

  const historyPayload = state.chatHistory.slice(-12).map((item) => ({
    role: item.role,
    text: item.text,
  }));

  state.chatHistory.push({ role: 'user', text: cleanText });
  state.chatBusy = true;
  $('chat-send-btn').disabled = true;
  renderChatMessages();

  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: cleanText,
        history: historyPayload,
      }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(
        data?.error || `Could not reach the AI Assistant right now (HTTP ${res.status}).`
      );
    }

    state.chatHistory.push({
      role: 'model',
      text: data.reply || 'How else can I help you with EduFee PK?',
      openSignup: Boolean(data.openSignup),
    });
  } catch (err) {
    state.chatHistory.push({
      role: 'model',
      text: err?.message || 'Unable to connect right now. Please try again in a moment.',
      openSignup: false,
    });
  } finally {
    state.chatBusy = false;
    $('chat-send-btn').disabled = false;
    renderChatMessages();
  }
}

bootstrap();
