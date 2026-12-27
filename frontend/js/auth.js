/* ============================================================================
 * Dostify Auth — Gmail 6-Digit OTP ONLY + Google Sign-In + Onboarding
 * STRICTLY NO mobile number / phone auth / SMS OTP anywhere.
 * ========================================================================== */
import {
  html, useState, useEffect, useRef,
  auth, db, doc, getDoc, writeBatch, serverTimestamp,
  signInWithPopup, GoogleAuthProvider, signInWithCustomToken, signOut, signInWithGoogleSecure,
  apiFetch, toast, errText, primeUserCache, Icon,
} from './config.js';

export function AuthScreen({ theme, onToggleTheme }) {
  const [step, setStep] = useState('email'); // 'email' | 'otp'
  const [email, setEmail] = useState('');
  const [digits, setDigits] = useState(['', '', '', '', '', '']);
  const [busy, setBusy] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const inputRefs = useRef([]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  useEffect(() => {
    if (step === 'otp') {
      setTimeout(() => inputRefs.current[0]?.focus(), 60);
    }
  }, [step]);

  const sendOtp = async (e) => {
    e?.preventDefault();
    const clean = email.trim().toLowerCase();
    if (!/^[a-z0-9._%+-]+@(gmail|googlemail)\.com$/.test(clean)) {
      toast('Enter a valid @gmail.com address to receive your 6-digit code.', true);
      return;
    }
    setBusy(true);
    try {
      const res = await apiFetch('/api/auth/send-otp', {
        method: 'POST',
        body: JSON.stringify({ email: clean }),
      }, { authRequired: false });
      setEmail(clean);
      setDigits(['', '', '', '', '', '']);
      setStep('otp');
      setCooldown(res.resendCooldownSec || 60);
      toast('6-digit code sent to your Gmail.');
    } catch (err) {
      if (err.retryAfterSec) setCooldown(err.retryAfterSec);
      toast(err.message || 'Could not send OTP.', true);
    }
    setBusy(false);
  };

  const verifyOtp = async (codeOverride) => {
    const otp = (codeOverride || digits.join('')).trim();
    if (!/^\d{6}$/.test(otp)) {
      toast('Enter all 6 digits from your email.', true);
      return;
    }
    setBusy(true);
    try {
      const res = await apiFetch('/api/auth/verify-otp', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim().toLowerCase(), otp }),
      }, { authRequired: false });
      await signInWithCustomToken(auth, res.customToken);
      toast('Welcome to Dostify.');
    } catch (err) {
      toast(err.message || 'Invalid or expired code.', true);
      setDigits(['', '', '', '', '', '']);
      inputRefs.current[0]?.focus();
    }
    setBusy(false);
  };

  const onDigitChange = (idx, value) => {
    const only = value.replace(/\D/g, '');
    if (!only) {
      const next = [...digits];
      next[idx] = '';
      setDigits(next);
      return;
    }
    if (only.length > 1) {
      const chars = only.slice(0, 6).split('');
      const next = ['', '', '', '', '', ''];
      chars.forEach((c, i) => { next[i] = c; });
      setDigits(next);
      const focusIdx = Math.min(chars.length, 5);
      inputRefs.current[focusIdx]?.focus();
      if (chars.length === 6) verifyOtp(next.join(''));
      return;
    }
    const next = [...digits];
    next[idx] = only;
    setDigits(next);
    if (idx < 5) inputRefs.current[idx + 1]?.focus();
    if (next.every((d) => d !== '')) verifyOtp(next.join(''));
  };

  const onDigitKeyDown = (idx, e) => {
    if (e.key === 'Backspace' && !digits[idx] && idx > 0) {
      inputRefs.current[idx - 1]?.focus();
    } else if (e.key === 'ArrowLeft' && idx > 0) {
      inputRefs.current[idx - 1]?.focus();
    } else if (e.key === 'ArrowRight' && idx < 5) {
      inputRefs.current[idx + 1]?.focus();
    }
  };

  const onDigitPaste = (e) => {
    const pasted = (e.clipboardData?.getData('text') || '').replace(/\D/g, '').slice(0, 6);
    if (!pasted) return;
    e.preventDefault();
    const next = ['', '', '', '', '', ''];
    pasted.split('').forEach((c, i) => { next[i] = c; });
    setDigits(next);
    inputRefs.current[Math.min(pasted.length - 1, 5)]?.focus();
    if (pasted.length === 6) verifyOtp(next.join(''));
  };

  const googleSignIn = async () => {
    setGoogleBusy(true);
    try {
      await signInWithGoogleSecure();
    } catch (e) {
      toast(errText(e), true);
    }
    setGoogleBusy(false);
  };

  return html`
    <div class="auth-page">
      <section class="auth-brand-pane">
        <div class="brand-lockup">
          <img src="./icon.svg" width="38" height="38" alt="Dostify" />
          <span>Dostify</span>
        </div>

        <div class="auth-hero-copy">
          <h1>Apne log, apni duniya.</h1>
          <p>
            Stay close to your campus circle with fast messaging, voice notes,
            HD photo &amp; video sharing, live calls, and 24-hour status updates.
          </p>
          <div class="auth-highlights">
            <div>
              <b>Instant messaging</b>
              <span>Typing indicators, blue ticks, replies, reactions, and group chats.</span>
            </div>
            <div>
              <b>Voice &amp; video calls</b>
              <span>One-tap audio and video calling with real-time ringtones and call logs.</span>
            </div>
            <div>
              <b>Media &amp; voice notes</b>
              <span>Share full-resolution photos, videos, PDFs, and recorded audio messages.</span>
            </div>
            <div>
              <b>Gmail sign-in only</b>
              <span>Sign in with a 6-digit Gmail code or Google — no phone number needed.</span>
            </div>
          </div>
        </div>

        <div class="auth-foot">Dostify · Designed for college communities</div>
      </section>

      <section class="auth-form-pane">
        <button class="icon-btn auth-theme-btn" onClick=${onToggleTheme}
          title="Switch theme" aria-label="Switch theme">
          ${Icon(theme === 'dark' ? 'sun' : 'moon', 20)}
        </button>

        <div class="auth-card">
          ${step === 'email' ? html`
            <h2>Sign in to Dostify</h2>
            <p class="sub">Enter your Gmail address and we'll send you a 6-digit sign-in code.</p>

            <form onSubmit=${sendOtp}>
              <label class="field">
                <span class="field-label">Gmail address</span>
                <input
                  class="input"
                  type="email"
                  required
                  autocomplete="email"
                  placeholder="yourname@gmail.com"
                  value=${email}
                  onInput=${(e) => setEmail(e.target.value)}
                />
              </label>

              <button type="submit" class="btn pri full" style="margin-top:16px" disabled=${busy}>
                ${busy ? 'Sending code…' : 'Send 6-digit code'}
              </button>
            </form>

            <div class="auth-divider">or</div>

            <button type="button" class="btn ghost full" disabled=${googleBusy} onClick=${googleSignIn}>
              ${googleBusy ? 'Connecting…' : 'Continue with Google'}
            </button>
          ` : html`
            <h2>Check your Gmail</h2>
            <p class="sub">
              Enter the 6-digit code sent to <b>${email}</b>.
              ${' '}<button type="button" class="link-btn" onClick=${() => setStep('email')}>Change</button>
            </p>

            <form onSubmit=${(e) => { e.preventDefault(); verifyOtp(); }}>
              <div class="otp-grid" onPaste=${onDigitPaste}>
                ${digits.map((val, idx) => html`
                  <input
                    key=${idx}
                    ref=${(el) => { inputRefs.current[idx] = el; }}
                    class="otp-box"
                    type="text"
                    inputMode="numeric"
                    maxLength="6"
                    autocomplete=${idx === 0 ? 'one-time-code' : 'off'}
                    aria-label=${'Digit ' + (idx + 1)}
                    value=${val}
                    onInput=${(e) => onDigitChange(idx, e.target.value)}
                    onKeyDown=${(e) => onDigitKeyDown(idx, e)}
                  />
                `)}
              </div>

              <div class="otp-meta">
                <span>Code expires in 5 minutes</span>
                <button type="button" class="link-btn" disabled=${cooldown > 0 || busy} onClick=${sendOtp}>
                  ${cooldown > 0 ? `Resend in ${cooldown}s` : 'Resend code'}
                </button>
              </div>

              <button type="submit" class="btn pri full" style="margin-top:18px"
                disabled=${busy || digits.join('').length < 6}>
                ${busy ? 'Verifying…' : 'Verify & sign in'}
              </button>
            </form>
          `}
        </div>
      </section>
    </div>
  `;
}

/* ---------- First-Time Onboarding (Permanent Unique @username) ---------- */
export function Onboarding({ user, onComplete }) {
  const [form, setForm] = useState({
    username: '',
    name: (user.displayName || '').slice(0, 50),
    about: 'Hey there! I am using Dostify.',
    college: '',
    course: '',
    interests: '',
  });
  const [busy, setBusy] = useState(false);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    const uname = form.username.trim().toLowerCase();
    if (!/^[a-z0-9_]{3,20}$/.test(uname)) {
      toast('Username must be 3–20 characters: lowercase letters, numbers, or underscores.', true);
      return;
    }
    const name = form.name.trim().slice(0, 50);
    if (!name) {
      toast('Please enter your display name.', true);
      return;
    }
    setBusy(true);
    try {
      const unameRef = doc(db, 'usernames', uname);
      if ((await getDoc(unameRef)).exists()) {
        throw new Error(`@${uname} is already taken. Try another one.`);
      }
      const profileData = {
        uid: user.uid,
        username: uname,
        name,
        about: form.about.trim().slice(0, 200),
        bio: form.about.trim().slice(0, 200),
        photo: (user.photoURL && user.photoURL.startsWith('https://')) ? user.photoURL : '',
        college: form.college.trim().slice(0, 80),
        course: form.course.trim().slice(0, 80),
        interests: form.interests.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 10),
        online: true,
        fcmTokens: [],
      };
      const batch = writeBatch(db);
      batch.set(unameRef, { uid: user.uid, createdAt: serverTimestamp() });
      batch.set(doc(db, 'users', user.uid), {
        ...profileData,
        lastSeen: serverTimestamp(),
        createdAt: serverTimestamp(),
      });
      await batch.commit();
      primeUserCache(profileData);
      onComplete({ ...profileData, createdAt: null, lastSeen: null });
      toast('Profile ready. Welcome to Dostify!');
    } catch (err) {
      toast(errText(err), true);
    }
    setBusy(false);
  };

  return html`
    <div class="auth-form-pane" style="min-height:100vh">
      <div class="auth-card" style="max-width:450px">
        <div class="brand-lockup" style="margin-bottom:16px">
          <img src="./icon.svg" width="32" height="32" alt="Dostify" />
          <span style="color:var(--accent)">Dostify</span>
        </div>
        <h2>Set up your profile</h2>
        <p class="sub">Pick a unique username so classmates can find and message you.</p>

        <form onSubmit=${submit}>
          <label class="field">
            <span class="field-label">Username (permanent)</span>
            <input class="input" required maxLength="20" placeholder="e.g. aarav_sharma"
              value=${form.username} onInput=${set('username')} />
          </label>
          <label class="field">
            <span class="field-label">Display name</span>
            <input class="input" required maxLength="50" placeholder="Your full name"
              value=${form.name} onInput=${set('name')} />
          </label>
          <label class="field">
            <span class="field-label">About</span>
            <input class="input" maxLength="200" placeholder="What are you up to?"
              value=${form.about} onInput=${set('about')} />
          </label>
          <div class="row">
            <label class="field sp">
              <span class="field-label">College</span>
              <input class="input" maxLength="80" placeholder="College name"
                value=${form.college} onInput=${set('college')} />
            </label>
            <label class="field sp">
              <span class="field-label">Course</span>
              <input class="input" maxLength="80" placeholder="B.Tech, BBA…"
                value=${form.course} onInput=${set('course')} />
            </label>
          </div>
          <label class="field">
            <span class="field-label">Interests (comma separated)</span>
            <input class="input" maxLength="120" placeholder="Music, Cricket, Coding"
              value=${form.interests} onInput=${set('interests')} />
          </label>

          <button type="submit" class="btn pri full" style="margin-top:20px" disabled=${busy}>
            ${busy ? 'Creating profile…' : 'Start chatting'}
          </button>
          <button type="button" class="btn ghost full sm" style="margin-top:8px"
            onClick=${() => signOut(auth)}>
            Sign out
          </button>
        </form>
      </div>
    </div>
  `;
}
