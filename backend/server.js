import 'dotenv/config';
import crypto from 'node:crypto';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import nodemailer from 'nodemailer';
import admin from 'firebase-admin';
import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { AccessToken } from 'livekit-server-sdk';

/* ============================================================================
 * 1. Environment & Configuration Validation
 * ========================================================================== */
const PORT = Number(process.env.PORT || 4000);
const NODE_ENV = process.env.NODE_ENV || 'development';
const STRICT_GMAIL_ONLY = String(process.env.STRICT_GMAIL_ONLY || 'true').toLowerCase() !== 'false';
const OTP_SECRET = process.env.OTP_SECRET || '';
const OTP_TTL_MS = 5 * 60 * 1000; // 5 minutes
const OTP_RESEND_COOLDOWN_MS = 60 * 1000; // 60 seconds
const OTP_MAX_ATTEMPTS = 5;
const OTP_MAX_SENDS_PER_HOUR = 6;

const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((s) => s.trim().replace(/\/+$/, ''))
  .filter(Boolean);

const LIVEKIT_URL = (process.env.LIVEKIT_URL || '').trim();
const LIVEKIT_API_KEY = (process.env.LIVEKIT_API_KEY || '').trim();
const LIVEKIT_API_SECRET = (process.env.LIVEKIT_API_SECRET || '').trim();

const CLOUDINARY_CLOUD_NAME = (process.env.CLOUDINARY_CLOUD_NAME || '').trim();
const CLOUDINARY_API_KEY = (process.env.CLOUDINARY_API_KEY || '').trim();
const CLOUDINARY_API_SECRET = (process.env.CLOUDINARY_API_SECRET || '').trim();
const CLOUDINARY_FOLDER_PREFIX = (process.env.CLOUDINARY_FOLDER_PREFIX || 'dostify').replace(/^\/+|\/+$/g, '');

const BREVO_API_KEY = (process.env.BREVO_API_KEY || '').trim();
const BREVO_SENDER_EMAIL = (process.env.BREVO_SENDER_EMAIL || '').trim();
const BREVO_SENDER_NAME = (process.env.BREVO_SENDER_NAME || 'Dostify').trim();
const RESEND_API_KEY = (process.env.RESEND_API_KEY || '').trim();
const GMAIL_USER = (process.env.GMAIL_USER || '').trim();
const GMAIL_APP_PASSWORD = (process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '');
const EMAIL_FROM = (process.env.EMAIL_FROM || (GMAIL_USER ? `Dostify <${GMAIL_USER}>` : '')).trim();

/* ============================================================================
 * 2. Firebase Admin SDK Initialization (single instance)
 * ========================================================================== */
function initFirebaseAdmin() {
  if (admin.apps.length > 0) return admin.app();

  const projectId = (process.env.FIREBASE_PROJECT_ID || 'dostify-fun').trim();
  const rawJson = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  const base64Json = (process.env.FIREBASE_SERVICE_ACCOUNT_BASE64 || '').trim();
  const clientEmail = (process.env.FIREBASE_CLIENT_EMAIL || '').trim();
  const privateKey = (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n');

  let credential;
  if (rawJson) {
    const parsed = JSON.parse(rawJson);
    if (parsed.private_key) parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
    credential = admin.credential.cert(parsed);
  } else if (base64Json) {
    const decoded = Buffer.from(base64Json, 'base64').toString('utf8');
    const parsed = JSON.parse(decoded);
    if (parsed.private_key) parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
    credential = admin.credential.cert(parsed);
  } else if (clientEmail && privateKey) {
    credential = admin.credential.cert({ projectId, clientEmail, privateKey });
  } else {
    credential = admin.credential.applicationDefault();
  }

  return admin.initializeApp({ credential, projectId });
}

const firebaseApp = initFirebaseAdmin();
const adminAuth = admin.auth(firebaseApp);
const adminMessaging = admin.messaging(firebaseApp);
const databaseId = (process.env.FIRESTORE_DATABASE_ID || '').trim();
const adminDb = databaseId && databaseId !== '(default)'
  ? getFirestore(firebaseApp, databaseId)
  : getFirestore(firebaseApp);

/* ============================================================================
 * 3. Email Transporter (Resend API OR Nodemailer Gmail SMTP)
 * ========================================================================== */
let mailTransporter = null;
if (!RESEND_API_KEY && GMAIL_USER && GMAIL_APP_PASSWORD) {
  mailTransporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: GMAIL_USER,
      pass: GMAIL_APP_PASSWORD,
    },
  });
}

const brevoConfigured = Boolean(BREVO_API_KEY && BREVO_SENDER_EMAIL);
const emailConfigured = Boolean(brevoConfigured || RESEND_API_KEY || mailTransporter);
const livekitConfigured = Boolean(
  LIVEKIT_URL &&
  LIVEKIT_API_KEY &&
  LIVEKIT_API_SECRET &&
  !LIVEKIT_URL.includes('YOUR_PROJECT')
);
const cloudinaryConfigured = Boolean(
  CLOUDINARY_CLOUD_NAME && CLOUDINARY_API_KEY && CLOUDINARY_API_SECRET
);

const BRAND_LOGO_URL = (() => {
  const configured = (process.env.BRAND_LOGO_URL || '').trim();
  if (/^https?:\/\//i.test(configured)) return configured;
  return 'https://dostify.ashutoshsingh.online/dostify-logo.png';
})();

function buildOtpEmailHtml(otp) {
  const safeOtp = String(otp).replace(/\D/g, '').slice(0, 6);
  const cells = safeOtp
    .split('')
    .map(
      (d) =>
        `<td align="center" valign="middle" style="width:16.66%;height:50px;background:#13212a;border:1px solid #00a884;border-radius:10px;font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:24px;font-weight:800;color:#e9edef;line-height:50px;mso-line-height-rule:exactly;">${d}</td>`
    )
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1.0" />
  <meta name="color-scheme" content="dark light" />
  <meta name="supported-color-schemes" content="dark light" />
  <title>Dostify Sign-In Code</title>
</head>
<body style="margin:0;padding:18px 10px;background:#070d11;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#e9edef;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:440px;margin:0 auto;background:#0b141a;border-radius:20px;border:1px solid #1d323c;overflow:hidden;">
    <tr>
      <td style="padding:26px 24px 20px;background:linear-gradient(135deg,#071419 0%,#0b2621 60%,#0a1e24 100%);border-bottom:1px solid #163330;text-align:center;">
        <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center" style="margin:0 auto;">
          <tr>
            <td align="center" style="padding-bottom:12px;">
              <img src="${BRAND_LOGO_URL}" width="64" height="64" alt="Dostify" style="display:block;width:64px;height:64px;border-radius:16px;border:1px solid rgba(0,229,160,0.45);box-shadow:0 8px 24px rgba(0,168,132,0.35);object-fit:cover;background:#0b141a;color:#00e5a0;font-weight:800;font-size:20px;text-align:center;line-height:64px;" />
            </td>
          </tr>
          <tr>
            <td align="center">
              <div style="font-size:24px;font-weight:800;letter-spacing:-0.02em;color:#ffffff;">Dostify</div>
              <div style="margin-top:4px;font-size:12px;letter-spacing:0.06em;text-transform:uppercase;color:#34d399;font-weight:600;">Secure Sign-In Verification</div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
    <tr>
      <td style="padding:28px 18px 26px;text-align:center;background:#0b141a;">
        <p style="margin:0 0 20px;font-size:14px;line-height:1.55;color:#aebac1;">
          Enter this 6-digit verification code to sign in to Dostify.<br />
          It expires in <strong style="color:#ffffff;">5 minutes</strong>.
        </p>

        <table role="presentation" width="100%" cellspacing="6" cellpadding="0" border="0" align="center" style="max-width:324px;margin:0 auto;table-layout:fixed;border-collapse:separate;">
          <tr>${cells}</tr>
        </table>

        <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center" style="margin:18px auto 0;">
          <tr>
            <td style="padding:7px 14px;background:#111b21;border:1px solid #222e35;border-radius:999px;font-size:12px;color:#8696a0;">
              Plain code: <strong style="color:#00e5a0;font-family:'SFMono-Regular',Consolas,monospace;letter-spacing:0.14em;">${safeOtp}</strong>
            </td>
          </tr>
        </table>

        <p style="margin:22px 0 0;font-size:12px;line-height:1.5;color:#718591;">
          Never share this code with anyone. If you didn’t request this sign-in, you can safely ignore this email.
        </p>
      </td>
    </tr>
    <tr>
      <td style="padding:14px 20px;background:#091015;border-top:1px solid #162229;text-align:center;font-size:11px;color:#5c6f7a;">
        Dostify · Apne Log, Apni Duniya.
      </td>
    </tr>
  </table>
</body>
</html>`;
}

async function sendOtpEmail(toEmail, otp) {
  const subject = `${otp} is your Dostify sign-in code`;
  const text = `Your Dostify 6-digit sign-in code is: ${otp}\n\nThis code expires in 5 minutes. Do not share it with anyone.`;
  const html = buildOtpEmailHtml(otp);

  if (brevoConfigured) {
    const resp = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': BREVO_API_KEY,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        sender: { name: BREVO_SENDER_NAME || 'Dostify', email: BREVO_SENDER_EMAIL },
        to: [{ email: toEmail }],
        subject,
        textContent: text,
        htmlContent: html,
      }),
    });
    if (!resp.ok) {
      const detail = await resp.text().catch(() => '');
      throw new Error(`Brevo API error (${resp.status}): ${detail.slice(0, 200)}`);
    }
    return;
  }

  if (RESEND_API_KEY) {
    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: EMAIL_FROM || 'Dostify <onboarding@resend.dev>',
        to: [toEmail],
        subject,
        text,
        html,
      }),
    });
    if (!resp.ok) {
      const detail = await resp.text().catch(() => '');
      throw new Error(`Resend API error (${resp.status}): ${detail.slice(0, 200)}`);
    }
    return;
  }

  if (mailTransporter) {
    await mailTransporter.sendMail({
      from: EMAIL_FROM || `Dostify <${GMAIL_USER}>`,
      to: toEmail,
      subject,
      text,
      html,
    });
    return;
  }

  throw new Error('Email service is not configured. Set BREVO_API_KEY + BREVO_SENDER_EMAIL (or RESEND_API_KEY / GMAIL_USER + GMAIL_APP_PASSWORD).');
}

/* ============================================================================
 * 4. Security Helpers
 * ========================================================================== */
function normalizeEmail(raw) {
  return String(raw || '').trim().toLowerCase();
}

function isValidEmail(email) {
  if (!email || email.length > 254) return false;
  const emailRegex = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;
  if (!emailRegex.test(email)) return false;
  if (STRICT_GMAIL_ONLY) {
    return email.endsWith('@gmail.com') || email.endsWith('@googlemail.com');
  }
  return true;
}

function hashEmail(email) {
  return crypto.createHash('sha256').update(`dostify-email:${email}`).digest('hex');
}

function deriveOtpHash(otp, saltHex) {
  const input = OTP_SECRET ? `${OTP_SECRET}:${otp}` : otp;
  return crypto.scryptSync(input, Buffer.from(saltHex, 'hex'), 32).toString('hex');
}

function safeEqualHex(a, b) {
  try {
    const ba = Buffer.from(a, 'hex');
    const bb = Buffer.from(b, 'hex');
    if (ba.length !== bb.length) return false;
    return crypto.timingSafeEqual(ba, bb);
  } catch {
    return false;
  }
}

function isSafeId(id) {
  return typeof id === 'string' && id.length >= 1 && id.length <= 128 && /^[a-zA-Z0-9_-]+$/.test(id);
}

function truncateText(value, max = 140) {
  const s = String(value || '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function cloudinarySign(params, apiSecret) {
  const sorted = Object.keys(params)
    .filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== '')
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&');
  return crypto.createHash('sha1').update(`${sorted}${apiSecret}`).digest('hex');
}

/* ============================================================================
 * 5. Express App & Middleware
 * ========================================================================== */
const app = express();
app.set('trust proxy', 1);

app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(express.json({ limit: '512kb' }));

app.use(
  cors({
    origin(origin, callback) {
      if (!origin) return callback(null, true);
      const clean = origin.replace(/\/+$/, '');
      if (ALLOWED_ORIGINS.length === 0 && NODE_ENV !== 'production') {
        return callback(null, true);
      }
      if (ALLOWED_ORIGINS.includes(clean)) {
        return callback(null, true);
      }
      return callback(new Error(`Origin ${clean} is not allowed by CORS policy.`));
    },
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    maxAge: 86400,
  })
);

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 90,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please slow down.' },
});

const otpSendLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many OTP requests from this IP. Try again in 15 minutes.' },
});

const otpVerifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 25,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many verification attempts. Try again shortly.' },
});

app.use('/api', apiLimiter);

async function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing Authorization Bearer token.' });
  }
  const idToken = authHeader.slice(7).trim();
  if (!idToken) {
    return res.status(401).json({ error: 'Empty ID token.' });
  }
  try {
    const decoded = await adminAuth.verifyIdToken(idToken);
    req.user = decoded;
    return next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired Firebase ID token.' });
  }
}

/* ============================================================================
 * 6. Health Check
 * ========================================================================== */
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'dostify-backend',
    timestamp: new Date().toISOString(),
    features: {
      emailOtp: emailConfigured,
      strictGmailOnly: STRICT_GMAIL_ONLY,
      livekit: livekitConfigured,
      cloudinary: cloudinaryConfigured,
      turn: Boolean(process.env.TURN_URL && process.env.TURN_USERNAME && process.env.TURN_CREDENTIAL),
      fcm: true,
    },
  });
});

app.get('/api/rtc/config', (_req, res) => {
  const turnUrl = (process.env.TURN_URL || '').trim();
  const turnUsername = (process.env.TURN_USERNAME || '').trim();
  const turnCredential = (process.env.TURN_CREDENTIAL || '').trim();
  const turnReady = Boolean(turnUrl && turnUsername && turnCredential);

  const iceServers = [
    {
      urls: [
        'stun:stun.l.google.com:19302',
        'stun:stun1.l.google.com:19302',
      ],
    },
  ];
  if (turnReady) {
    iceServers.push({
      urls: turnUrl.split(',').map((u) => u.trim()).filter(Boolean),
      username: turnUsername,
      credential: turnCredential,
    });
  }

  res.json({
    ok: true,
    iceServers,
    turnConfigured: turnReady,
    livekitConfigured,
    livekitUrl: livekitConfigured ? LIVEKIT_URL : null,
  });
});

/* ============================================================================
 * 7. Auth Routes — Gmail 6-Digit OTP ONLY (No Mobile Number Auth)
 * ========================================================================== */
app.post('/api/auth/send-otp', otpSendLimiter, async (req, res) => {
  try {
    if (!emailConfigured) {
      return res.status(503).json({
        error: 'Email OTP service is not configured on the server. Set BREVO_API_KEY and BREVO_SENDER_EMAIL.',
      });
    }

    const email = normalizeEmail(req.body?.email);
    if (!isValidEmail(email)) {
      return res.status(400).json({
        error: STRICT_GMAIL_ONLY
          ? 'Please enter a valid @gmail.com email address.'
          : 'Please enter a valid email address.',
      });
    }

    const emailHash = hashEmail(email);
    const otpRef = adminDb.collection('email_otps').doc(emailHash);
    const nowMs = Date.now();
    const otp = crypto.randomInt(100000, 1000000).toString();
    const salt = crypto.randomBytes(16).toString('hex');
    const otpHash = deriveOtpHash(otp, salt);

    await adminDb.runTransaction(async (tx) => {
      const snap = await tx.get(otpRef);
      let windowStartMs = nowMs;
      let sendCount = 0;

      if (snap.exists) {
        const data = snap.data();
        const lastSentMs = data.lastSentAt?.toMillis?.() || 0;
        const elapsed = nowMs - lastSentMs;

        if (elapsed < OTP_RESEND_COOLDOWN_MS) {
          const waitSec = Math.ceil((OTP_RESEND_COOLDOWN_MS - elapsed) / 1000);
          const err = new Error(`Please wait ${waitSec}s before requesting another code.`);
          err.statusCode = 429;
          err.retryAfterSec = waitSec;
          throw err;
        }

        const existingWindowMs = data.windowStart?.toMillis?.() || 0;
        if (nowMs - existingWindowMs < 60 * 60 * 1000) {
          windowStartMs = existingWindowMs;
          sendCount = Number(data.sendCount || 0);
        }

        if (sendCount >= OTP_MAX_SENDS_PER_HOUR) {
          const err = new Error('Maximum OTP limit reached for this hour. Try again later.');
          err.statusCode = 429;
          throw err;
        }
      }

      tx.set(otpRef, {
        email,
        otpHash,
        salt,
        attempts: 0,
        expiresAt: Timestamp.fromMillis(nowMs + OTP_TTL_MS),
        lastSentAt: Timestamp.fromMillis(nowMs),
        windowStart: Timestamp.fromMillis(windowStartMs),
        sendCount: sendCount + 1,
      });
    });

    await sendOtpEmail(email, otp);

    return res.json({
      ok: true,
      message: 'A 6-digit verification code has been sent to your Gmail.',
      expiresInSec: Math.floor(OTP_TTL_MS / 1000),
      resendCooldownSec: Math.floor(OTP_RESEND_COOLDOWN_MS / 1000),
    });
  } catch (err) {
    if (err?.statusCode === 429) {
      return res.status(429).json({
        error: err.message,
        ...(err.retryAfterSec ? { retryAfterSec: err.retryAfterSec } : {}),
      });
    }
    console.error('[send-otp] failed:', err?.message || err);
    return res.status(500).json({ error: 'Could not send verification email. Please try again.' });
  }
});

app.post('/api/auth/verify-otp', otpVerifyLimiter, async (req, res) => {
  try {
    const email = normalizeEmail(req.body?.email);
    const otp = String(req.body?.otp || '').trim();

    if (!isValidEmail(email)) {
      return res.status(400).json({ error: 'Invalid email address.' });
    }
    if (!/^\d{6}$/.test(otp)) {
      return res.status(400).json({ error: 'Enter the complete 6-digit numeric code.' });
    }

    const emailHash = hashEmail(email);
    const otpRef = adminDb.collection('email_otps').doc(emailHash);
    const nowMs = Date.now();

    const verification = await adminDb.runTransaction(async (tx) => {
      const snap = await tx.get(otpRef);
      if (!snap.exists) {
        return { ok: false, status: 400, error: 'No active code found. Request a new 6-digit code.' };
      }

      const data = snap.data();
      const expiresMs = data.expiresAt?.toMillis?.() || 0;
      const attempts = Number(data.attempts || 0);

      if (expiresMs < nowMs) {
        tx.delete(otpRef);
        return { ok: false, status: 400, error: 'This code has expired. Please request a new one.' };
      }
      if (attempts >= OTP_MAX_ATTEMPTS) {
        tx.delete(otpRef);
        return { ok: false, status: 429, error: 'Too many wrong attempts. Please request a new code.' };
      }

      const computedHash = deriveOtpHash(otp, data.salt);
      const matched = safeEqualHex(computedHash, data.otpHash);

      if (!matched) {
        const nextAttempts = attempts + 1;
        if (nextAttempts >= OTP_MAX_ATTEMPTS) {
          tx.delete(otpRef);
          return { ok: false, status: 429, error: 'Too many wrong attempts. Request a new code.' };
        }
        tx.update(otpRef, { attempts: nextAttempts });
        const left = OTP_MAX_ATTEMPTS - nextAttempts;
        return {
          ok: false,
          status: 400,
          error: `Incorrect code. ${left} attempt${left === 1 ? '' : 's'} remaining.`,
        };
      }

      tx.delete(otpRef);
      return { ok: true };
    });

    if (!verification.ok) {
      return res.status(verification.status).json({ error: verification.error });
    }

    let userRecord;
    try {
      userRecord = await adminAuth.getUserByEmail(email);
      if (!userRecord.emailVerified) {
        userRecord = await adminAuth.updateUser(userRecord.uid, { emailVerified: true });
      }
    } catch (lookupErr) {
      if (lookupErr?.code === 'auth/user-not-found') {
        userRecord = await adminAuth.createUser({
          email,
          emailVerified: true,
        });
      } else {
        throw lookupErr;
      }
    }

    const customToken = await adminAuth.createCustomToken(userRecord.uid, {
      auth_method: 'gmail_otp',
    });

    return res.json({
      ok: true,
      customToken,
      uid: userRecord.uid,
      email: userRecord.email,
    });
  } catch (err) {
    console.error('[verify-otp] failed:', err?.message || err);
    return res.status(500).json({ error: 'Verification failed. Please try again.' });
  }
});

/* ============================================================================
 * 8. Cloudinary Signed Upload Route (Photos, Videos <= 50 MB, Audio, Docs)
 * ========================================================================== */
const ALLOWED_UPLOAD_PURPOSES = {
  avatar: { sub: 'avatars', resourceTypes: ['image'], maxBytes: 10 * 1024 * 1024 },
  group: { sub: 'groups', resourceTypes: ['image'], maxBytes: 10 * 1024 * 1024 },
  chat: { sub: 'chat', resourceTypes: ['image', 'video', 'raw', 'auto'], maxBytes: 50 * 1024 * 1024 },
  status: { sub: 'status', resourceTypes: ['image', 'video'], maxBytes: 50 * 1024 * 1024 },
  feed: { sub: 'feed', resourceTypes: ['image', 'video'], maxBytes: 50 * 1024 * 1024 },
};

app.post('/api/media/signature', requireAuth, (req, res) => {
  if (!cloudinaryConfigured) {
    return res.status(503).json({
      error: 'Cloudinary is not configured on the server. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET.',
    });
  }

  const purpose = String(req.body?.purpose || 'chat').trim();
  const cfg = ALLOWED_UPLOAD_PURPOSES[purpose];
  if (!cfg) {
    return res.status(400).json({ error: 'Invalid upload purpose.' });
  }

  const requestedType = String(req.body?.resourceType || 'auto').trim();
  if (!cfg.resourceTypes.includes(requestedType)) {
    return res.status(400).json({ error: `Resource type "${requestedType}" is not allowed for ${purpose}.` });
  }

  const sizeBytes = Number(req.body?.fileSize || 0);
  const maxForType = requestedType === 'image'
    ? Math.min(cfg.maxBytes, 15 * 1024 * 1024)
    : requestedType === 'raw'
      ? Math.min(cfg.maxBytes, 25 * 1024 * 1024)
      : cfg.maxBytes;

  if (sizeBytes > maxForType) {
    return res.status(413).json({
      error: `File exceeds ${Math.round(maxForType / (1024 * 1024))} MB limit.`,
    });
  }

  const timestamp = Math.floor(Date.now() / 1000);
  const folder = `${CLOUDINARY_FOLDER_PREFIX}/${cfg.sub}/${req.user.uid}`;
  const signParams = { folder, timestamp };
  const signature = cloudinarySign(signParams, CLOUDINARY_API_SECRET);

  return res.json({
    ok: true,
    cloudName: CLOUDINARY_CLOUD_NAME,
    apiKey: CLOUDINARY_API_KEY,
    timestamp,
    signature,
    folder,
    resourceType: requestedType,
    maxBytes: maxForType,
    uploadUrl: `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/${requestedType}/upload`,
  });
});

/* ============================================================================
 * 9. LiveKit Token Route (Strictly Verified Membership)
 * ========================================================================== */
app.post('/api/livekit/token', requireAuth, async (req, res) => {
  try {
    if (!livekitConfigured) {
      return res.status(503).json({
        error: 'LiveKit is not configured on the server. Set LIVEKIT_URL, LIVEKIT_API_KEY, and LIVEKIT_API_SECRET.',
      });
    }

    const uid = req.user.uid;
    const chatId = String(req.body?.chatId || '').trim();
    const callId = String(req.body?.callId || '').trim();
    const kind = req.body?.kind === 'video' ? 'video' : 'audio';

    if (!isSafeId(chatId)) {
      return res.status(400).json({ error: 'Invalid chatId.' });
    }
    if (callId && !isSafeId(callId)) {
      return res.status(400).json({ error: 'Invalid callId.' });
    }

    const chatSnap = await adminDb.collection('chats').doc(chatId).get();
    if (!chatSnap.exists) {
      return res.status(404).json({ error: 'Chat not found.' });
    }
    const chatData = chatSnap.data();
    if (!Array.isArray(chatData?.members) || !chatData.members.includes(uid)) {
      return res.status(403).json({ error: 'You are not a member of this chat.' });
    }

    let roomName = `dostify-${chatId}`;
    if (callId) {
      const callSnap = await adminDb.collection('calls').doc(callId).get();
      if (!callSnap.exists) {
        return res.status(404).json({ error: 'Call record not found.' });
      }
      const callData = callSnap.data();
      const allowedParticipants = new Set([
        callData.callerUid,
        callData.calleeUid,
        ...(Array.isArray(callData.memberUids) ? callData.memberUids : []),
      ]);
      if (callData.chatId !== chatId || !allowedParticipants.has(uid)) {
        return res.status(403).json({ error: 'You are not authorized to join this call.' });
      }
      if (typeof callData.roomName === 'string' && /^[a-zA-Z0-9_-]{4,160}$/.test(callData.roomName)) {
        roomName = callData.roomName;
      }
    }

    const userSnap = await adminDb.collection('users').doc(uid).get();
    const profileName = userSnap.exists
      ? String(userSnap.data()?.name || userSnap.data()?.username || 'Dostify User').slice(0, 60)
      : String(req.body?.participantName || 'Dostify User').slice(0, 60);

    const token = new AccessToken(LIVEKIT_API_KEY, LIVEKIT_API_SECRET, {
      identity: uid,
      name: profileName,
      ttl: '2h',
    });

    token.addGrant({
      roomJoin: true,
      room: roomName,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    });

    const jwt = await token.toJwt();

    return res.json({
      ok: true,
      token: jwt,
      url: LIVEKIT_URL,
      roomName,
      kind,
    });
  } catch (err) {
    console.error('[livekit/token] failed:', err?.message || err);
    return res.status(500).json({ error: 'Could not issue call token.' });
  }
});

/* ============================================================================
 * 10. Push Notifications (FCM via Firebase Admin)
 * ========================================================================== */
app.post('/api/notify', requireAuth, async (req, res) => {
  try {
    const senderUid = req.user.uid;
    const type = String(req.body?.type || '').trim();
    const chatId = String(req.body?.chatId || '').trim();
    const callId = String(req.body?.callId || '').trim();
    const requestedRecipientUid = String(req.body?.recipientUid || '').trim();

    if (!['message', 'call', 'friend_request', 'status_reply'].includes(type)) {
      return res.status(400).json({ error: 'Invalid notification type.' });
    }

    const senderSnap = await adminDb.collection('users').doc(senderUid).get();
    const senderName = senderSnap.exists
      ? String(senderSnap.data()?.name || senderSnap.data()?.username || 'Someone')
      : 'Someone';

    let recipientUids = [];
    let title = 'Dostify';
    let body = 'New activity';
    let link = '/#/chats';
    let tag = `dostify-${type}`;

    if (type === 'message' || type === 'call' || type === 'status_reply') {
      if (!isSafeId(chatId)) {
        return res.status(400).json({ error: 'Invalid chatId.' });
      }
      const chatSnap = await adminDb.collection('chats').doc(chatId).get();
      if (!chatSnap.exists) {
        return res.status(404).json({ error: 'Chat not found.' });
      }
      const chat = chatSnap.data();
      if (!Array.isArray(chat?.members) || !chat.members.includes(senderUid)) {
        return res.status(403).json({ error: 'You are not a member of this chat.' });
      }

      recipientUids = chat.members.filter((m) => m !== senderUid);
      const isGroup = chat.type === 'group';

      if (type === 'call') {
        const kindLabel = req.body?.kind === 'video' ? 'video' : 'audio';
        title = isGroup ? `${chat.name || 'Group'} call` : `Incoming ${kindLabel} call`;
        body = `${senderName} is calling you on Dostify`;
        link = `/#/chats/${chatId}`;
        tag = `dostify-call-${callId || chatId}`;
      } else if (type === 'status_reply') {
        title = isGroup ? `${chat.name || 'Group'} · ${senderName}` : senderName;
        body = `Replied to your status: ${truncateText(req.body?.preview || 'New reply', 120)}`;
        link = `/#/chats/${chatId}`;
        tag = `dostify-chat-${chatId}`;
      } else {
        title = isGroup ? `${chat.name || 'Group'}` : senderName;
        const preview = truncateText(req.body?.preview || 'Sent a message', 140);
        body = isGroup ? `${senderName}: ${preview}` : preview;
        link = `/#/chats/${chatId}`;
        tag = `dostify-chat-${chatId}`;
      }
    } else if (type === 'friend_request') {
      if (!isSafeId(requestedRecipientUid) || requestedRecipientUid === senderUid) {
        return res.status(400).json({ error: 'Invalid recipientUid.' });
      }
      const reqDoc = await adminDb.collection('requests').doc(`${senderUid}_${requestedRecipientUid}`).get();
      if (!reqDoc.exists) {
        return res.status(403).json({ error: 'No active friend request found.' });
      }
      recipientUids = [requestedRecipientUid];
      title = 'New friend request';
      body = `${senderName} sent you a friend request on Dostify`;
      link = '/#/friends';
      tag = `dostify-req-${senderUid}`;
    }

    if (recipientUids.length === 0) {
      return res.json({ ok: true, sent: 0 });
    }

    // Batch fetch up to 50 recipient token lists
    const limitedRecipients = recipientUids.slice(0, 50);
    const userDocs = await Promise.all(
      limitedRecipients.map((uid) => adminDb.collection('users').doc(uid).get())
    );

    const tokenOwnerMap = new Map();
    const tokens = [];
    for (const snap of userDocs) {
      if (!snap.exists) continue;
      const list = Array.isArray(snap.data()?.fcmTokens) ? snap.data().fcmTokens : [];
      for (const tok of list) {
        if (typeof tok === 'string' && tok.length >= 20 && !tokenOwnerMap.has(tok)) {
          tokenOwnerMap.set(tok, snap.id);
          tokens.push(tok);
        }
      }
    }

    if (tokens.length === 0) {
      return res.json({ ok: true, sent: 0 });
    }

    let successCount = 0;
    const staleTokensByUser = new Map();

    // FCM multicast limit is 500 tokens per batch
    for (let i = 0; i < tokens.length; i += 500) {
      const chunk = tokens.slice(i, i + 500);
      const response = await adminMessaging.sendEachForMulticast({
        tokens: chunk,
        notification: { title, body },
        data: {
          type,
          chatId,
          callId,
          senderUid,
          link,
          tag,
        },
        webpush: {
          fcmOptions: { link },
          notification: {
            title,
            body,
            tag,
            renotify: true,
            requireInteraction: type === 'call',
          },
        },
      });

      successCount += response.successCount;
      response.responses.forEach((r, idx) => {
        if (!r.success) {
          const code = r.error?.code || '';
          if (
            code === 'messaging/registration-token-not-registered' ||
            code === 'messaging/invalid-registration-token'
          ) {
            const badTok = chunk[idx];
            const owner = tokenOwnerMap.get(badTok);
            if (owner) {
              if (!staleTokensByUser.has(owner)) staleTokensByUser.set(owner, []);
              staleTokensByUser.get(owner).push(badTok);
            }
          }
        }
      });
    }

    // Prune dead tokens in background
    await Promise.all(
      [...staleTokensByUser.entries()].map(([uid, deadTokens]) =>
        adminDb.collection('users').doc(uid).update({
          fcmTokens: FieldValue.arrayRemove(...deadTokens),
        }).catch(() => {})
      )
    );

    return res.json({ ok: true, sent: successCount, totalTokens: tokens.length });
  } catch (err) {
    console.error('[notify] failed:', err?.message || err);
    return res.status(500).json({ error: 'Could not send push notification.' });
  }
});

/* ============================================================================
 * 11. 404 & Error Handlers
 * ========================================================================== */
app.use('/api/*', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

app.use((err, _req, res, _next) => {
  if (String(err?.message || '').includes('CORS')) {
    return res.status(403).json({ error: err.message });
  }
  console.error('[server] unhandled error:', err?.message || err);
  return res.status(500).json({ error: 'Internal server error.' });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Dostify backend running on port ${PORT} (${NODE_ENV})`);
  console.log(`  Email OTP:  ${brevoConfigured ? 'Brevo API' : RESEND_API_KEY ? 'Resend API' : mailTransporter ? 'Gmail SMTP' : 'NOT CONFIGURED'}`);
  console.log(`  LiveKit:    ${livekitConfigured ? 'Configured' : 'NOT CONFIGURED'}`);
  console.log(`  Cloudinary: ${cloudinaryConfigured ? 'Configured' : 'NOT CONFIGURED'}`);
});
