# Dostify v2 — WhatsApp-Style Messenger + Campus Social App

A full-stack upgrade of **Dostify** (`dostify-fun`) with a Node.js + Express backend and a modular Preact + HTM PWA frontend.

## Architecture

```text
├── backend/
│   ├── package.json              # Express, Firebase Admin, LiveKit SDK, Nodemailer, Helmet
│   ├── .env.example              # All server-side secrets (never commit .env)
│   └── server.js                 # OTP auth, Cloudinary signer, LiveKit token, FCM notify
├── firestore.rules               # Hardened rules for every collection & action
└── frontend/                     # (Delivered in Part 2)
    ├── index.html
    ├── style.css
    ├── manifest.json
    ├── firebase-messaging-sw.js
    └── js/
        ├── config.js
        ├── auth.js
        ├── media.js
        ├── calls.js
        ├── chat.js
        ├── status.js
        ├── social.js
        └── app.js
```

## Security Cleanup (Do This First)

1. In your **LiveKit Cloud Dashboard**, **revoke/delete the old API Key** that was previously embedded inside the raw JWT in the old `index.html`, and create a fresh API Key + Secret.
2. Put the new `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, and `LIVEKIT_URL` **only** in `backend/.env` (or Render/Railway environment variables).

## 1. Firebase Console Setup

1. Open [Firebase Console](https://console.firebase.google.com/) → project **`dostify-fun`**.
2. **Authentication → Sign-in method:** Enable **Google** (Gmail 6-digit OTP uses your backend + Firebase Custom Tokens, so you do **not** need Phone Auth or SMS).
3. **Authentication → Settings → Authorized domains:** Add your live frontend domain (e.g. `yourusername.github.io`, `dostify.vercel.app`, and `localhost`).
4. **Firestore Database → Rules:** Paste the entire contents of `firestore.rules` and click **Publish**.
5. **Project Settings → Service accounts → Generate new private key:** Download the JSON and paste it as a single-line value in `FIREBASE_SERVICE_ACCOUNT_JSON` (or base64 encode it into `FIREBASE_SERVICE_ACCOUNT_BASE64`).
6. **Project Settings → Cloud Messaging → Web Push certificates:** Generate a VAPID key pair for `frontend/js/config.js` (`FCM_VAPID_KEY`).
7. **Composite indexes:** When you first open Chats, Calls, or Status, if Firebase logs a `"requires an index"` error in DevTools Console, click the direct link inside the error message to auto-create the index in one click.

## 2. Gmail 6-Digit OTP Email Provider

Choose **one** option in `backend/.env` (or Render dashboard):

- **Option A — Brevo (recommended for Render):** Create a free account at [brevo.com](https://www.brevo.com), verify a sender email, generate an API key, and set `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, and `BREVO_SENDER_NAME=Dostify`.
- **Option B — Resend:** Copy your API key into `RESEND_API_KEY`, and set `EMAIL_FROM`.
- **Option C — Gmail SMTP App Password:** Enable 2-Step Verification on your Google Account → create a 16-char **App Password** → set `GMAIL_USER` and `GMAIL_APP_PASSWORD`.

## 3. Cloudinary Setup (Free Full-Size Media Uploads)

1. Sign up at [cloudinary.com](https://cloudinary.com).
2. Copy **Cloud Name**, **API Key**, and **API Secret** from the Dashboard into `backend/.env`.
3. Uploads are **backend-signed** via `POST /api/media/signature`, so you do not need to leave an unsigned preset wide open. Supports HD photos (up to 15 MB), videos (up to 50 MB), voice notes, and documents (PDF/DOCX/ZIP up to 25 MB).

## 4. Deploy Backend on Render (One-Click Blueprint)

1. Push this repository to GitHub (`.gitignore` already blocks `.env` and Firebase service account JSON files).
2. In [Render](https://render.com) → **New → Blueprint** → select your GitHub repo.
3. Render automatically reads `render.yaml` (`rootDir: backend`, Node 20, `npm install`, `npm start`, health check `/api/health`).
4. Paste the prompted secret values (`ALLOWED_ORIGINS`, `FIREBASE_SERVICE_ACCOUNT_JSON`, `RESEND_API_KEY` or `GMAIL_USER`+`GMAIL_APP_PASSWORD`, `LIVEKIT_*`, `CLOUDINARY_*`).
5. Confirm deployment by opening `https://YOUR-BACKEND.onrender.com/api/health`.

## 5. Deploy Frontend on GitHub Pages (Automatic)

Camera, Microphone, Voice Notes (`MediaRecorder`), LiveKit Calling, and Service Workers **only work over `https://`** (or `localhost`).

1. Update `API_BASE_URL` in `frontend/js/config.js` to your live Render URL.
2. Push to `main`. The included `.github/workflows/deploy-pages.yml` automatically deploys `./frontend` to GitHub Pages (enable **Settings → Pages → Source: GitHub Actions** once).
3. Add your GitHub Pages domain (e.g. `https://YOUR_USERNAME.github.io`) to:
   - Render `ALLOWED_ORIGINS`
   - Firebase Console → **Authentication → Settings → Authorized domains**

## 6. Two-Device Verification Checklist

1. **Laptop (Wi-Fi)** signed in as Account A via Gmail 6-digit OTP.
2. **Phone (4G/5G mobile data)** signed in as Account B via Google Sign-In.
3. Test:
   - Profile photo upload & display across Chats, Feed, Status, and Calls
   - Text message, reply/quote, reactions, edit, forward, delete-for-everyone
   - Photo preview/lightbox, 10+ MB video, PDF document download, Voice Note record & playback speed
   - `Online` / `Last seen`, `typing…`, `recording audio…`, `✓` / `✓✓` grey / `✓✓` blue ticks
   - Group chat creation, colored sender names, add/remove members
   - Audio & video call ringtone, accept/reject, mute, camera flip, timer, chat call bubble, and Calls tab log
   - Status text/photo/video progress bar, seen-by viewer list, and status reply
   - Background FCM notification when app tab is closed
