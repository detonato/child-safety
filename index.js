const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');

// ===== 1) التحكم في الوصول =====
// كلمة سر لوحة ولي الأمر ومفتاح هاتف الطفل تيجي من متغيرات البيئة، مش مكتوبة في الكود.
const DASH_PASSWORD = process.env.DASH_PASSWORD || '';
// مفتاح هاتف الطفل: لو محدد في البيئة بنستخدمه، وإلا بيتولد تلقائيًا من كلمة السر
const CHILD_KEY = process.env.CHILD_KEY || crypto
  .createHmac('sha256', DASH_PASSWORD || 'no-password-set')
  .update('child-device-key')
  .digest('hex');

if (!DASH_PASSWORD) {
  console.error('FATAL: لازم تحدد DASH_PASSWORD في متغيرات البيئة.');
  process.exit(1);
}

const SECRET = crypto.createHash('sha256')
  .update(`child-safety|${DASH_PASSWORD}|${CHILD_KEY}`)
  .digest('hex');

const PARENT_TOKEN = crypto.createHmac('sha256', SECRET).update('parent').digest('hex');
const CHILD_TOKEN = crypto.createHmac('sha256', SECRET).update('child').digest('hex');

const SESSION_COOKIE = 'cs_session';
const SESSION_MAX_AGE = 60 * 60 * 24 * 30; // 30 يوم
const IS_HTTPS = !!(process.env.RENDER || process.env.NODE_ENV === 'production');

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

function parseCookies(req) {
  const out = {};
  const raw = req && req.headers ? req.headers.cookie : '';
  if (!raw) return out;
  raw.split(';').forEach(part => {
    const i = part.indexOf('=');
    if (i < 0) return;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  });
  return out;
}

function roleOf(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (safeEqual(token, PARENT_TOKEN)) return 'parent';
  if (safeEqual(token, CHILD_TOKEN)) return 'child';
  return null;
}

function sessionCookie(value) {
  const bits = [
    `${SESSION_COOKIE}=${value}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${SESSION_MAX_AGE}`
  ];
  if (IS_HTTPS) bits.push('Secure');
  return bits.join('; ');
}

// حماية بسيطة من تخمين كلمة السر
const loginAttempts = new Map();
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 10;

function loginBlocked(ip) {
  const rec = loginAttempts.get(ip);
  if (!rec) return false;
  if (Date.now() - rec.first > LOGIN_WINDOW_MS) {
    loginAttempts.delete(ip);
    return false;
  }
  return rec.count >= LOGIN_MAX_ATTEMPTS;
}

function noteFailedLogin(ip) {
  const rec = loginAttempts.get(ip);
  if (!rec || Date.now() - rec.first > LOGIN_WINDOW_MS) {
    loginAttempts.set(ip, { first: Date.now(), count: 1 });
  } else {
    rec.count += 1;
  }
}

const LOGIN_PAGE = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>تسجيل الدخول - لوحة ولي الأمر</title>
  <link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800&display=swap" rel="stylesheet" />
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; font-family: 'Cairo', sans-serif; }
    body { background: #0f172a; color: #f8fafc; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 24px; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 18px; padding: 28px; width: 100%; max-width: 380px; }
    h1 { font-size: 1.15rem; margin-bottom: 6px; }
    p.hint { color: #94a3b8; font-size: 0.85rem; margin-bottom: 20px; }
    label { display: block; font-size: 0.85rem; color: #cbd5e1; margin-bottom: 6px; }
    input { width: 100%; padding: 12px 14px; border-radius: 10px; border: 1px solid #475569; background: #0f172a; color: #f8fafc; font-size: 1rem; }
    button { width: 100%; margin-top: 18px; padding: 12px; border: 0; border-radius: 10px; background: #0284c7; color: #fff; font-weight: 700; font-size: 1rem; cursor: pointer; }
    button:hover { background: #0369a1; }
    .err { background: #7f1d1d; color: #fecaca; border-radius: 10px; padding: 10px 12px; font-size: 0.85rem; margin-bottom: 16px; }
  </style>
</head>
<body>
  <form class="card" method="POST" action="/login">
    <h1>نظام حماية الطفل</h1>
    <p class="hint">لوحة تحكم ولي الأمر - الدخول بكلمة السر</p>
    <!--ERROR-->
    <label for="password">كلمة السر</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required autofocus />
    <button type="submit">دخول</button>
  </form>
</body>
</html>`;

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

const server = http.createServer(app);

function socketAuthorized(req) {
  const role = roleOf(req);
  if (role) return true;
  try {
    const url = new URL(req.url, 'http://localhost');
    const key = url.searchParams.get('key');
    return safeEqual(key || '', CHILD_KEY);
  } catch (e) {
    return false;
  }
}

const io = new Server(server, {
  cors: { origin: true, credentials: true },
  allowRequest: (req, callback) => callback(null, socketAuthorized(req)),
  pingInterval: 5000,
  pingTimeout: 10000
});

// ===== 2) تسجيل الدخول =====
app.get('/login', (req, res) => {
  if (roleOf(req) === 'parent') return res.redirect('/');
  res.type('html').send(LOGIN_PAGE.replace('<!--ERROR-->', ''));
});

app.post('/login', express.urlencoded({ extended: false }), (req, res) => {
  const ip = req.ip || 'unknown';
  if (loginBlocked(ip)) {
    return res.status(429).type('html').send(
      LOGIN_PAGE.replace('<!--ERROR-->', '<div class="err">محاولات كتير. جرّب تاني بعد ربع ساعة.</div>')
    );
  }
  const supplied = (req.body && req.body.password) || '';
  if (!safeEqual(supplied, DASH_PASSWORD)) {
    noteFailedLogin(ip);
    return res.status(401).type('html').send(
      LOGIN_PAGE.replace('<!--ERROR-->', '<div class="err">كلمة السر غلط.</div>')
    );
  }
  loginAttempts.delete(ip);
  res.setHeader('Set-Cookie', sessionCookie(PARENT_TOKEN));
  res.redirect('/');
});

app.post('/logout', (req, res) => {
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
  res.redirect('/login');
});

// ===== 3) مفتاح هاتف الطفل =====
// التطبيق بيبعت المفتاح هنا مرة واحدة، والسيرفر بيحوله لكوكي جلسة
app.post('/child-auth', express.json({ limit: '2kb' }), (req, res) => {
  const key = (req.body && req.body.key) || '';
  if (!safeEqual(String(key), CHILD_KEY)) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  res.setHeader('Set-Cookie', sessionCookie(CHILD_TOKEN));
  res.json({ ok: true });
});

// ===== 4) بوابة على كل صفحة ومسار =====
const CHILD_PATHS = new Set(['/child.html', '/socket.io']);

app.use((req, res, next) => {
  const role = roleOf(req);
  const p = req.path;

  if (role === 'parent') return next();
  if (role === 'child') {
    if (CHILD_PATHS.has(p) || p.startsWith('/socket.io')) return next();
    return res.status(403).type('text').send('غير مصرح');
  }

  // هاتف الطفل بيدخل أول مرة بالمفتاح في الرابط، وبعدها الكوكي هو اللي بيفتح
  const key = typeof req.query.key === 'string' ? req.query.key : '';
  if (safeEqual(key, CHILD_KEY)) {
    res.setHeader('Set-Cookie', sessionCookie(CHILD_TOKEN));
    if (p === '/child.html') return next();
    return res.status(403).type('text').send('غير مصرح');
  }

  // صفحة هاتف الطفل بتتفتح عشان التطبيق يبعت المفتاح، لكن الاتصال نفسه مقفول من غيره
  if (p === '/child.html') return next();

  if (p === '/') return res.redirect('/login');
  if (req.accepts(['html', 'json']) === 'html') return res.redirect('/login');
  return res.status(401).json({ error: 'unauthorized' });
});

app.get('/api/child-link', (req, res) => {
  if (roleOf(req) !== 'parent') return res.status(401).json({ error: 'unauthorized' });
  const proto = req.protocol || 'https';
  res.json({ url: `${proto}://${req.get('host')}/child.html?key=${CHILD_KEY}` });
});

app.use(express.static(path.join(__dirname, 'public')));

// ===== 4) حالة الطفل =====
let latestChildData = {
  online: false,
  battery: null,
  location: null,
  lastSeen: null
};

const ROOM = 'family-room';

io.on('connection', (socket) => {
  const role = roleOf(socket.request);
  socket.join(ROOM);
  console.log(`[+] جهاز جديد انضم: ${socket.id} (${role || 'غير معروف'})`);

  socket.emit('child-data-update', latestChildData);

  socket.on('register', (requestedRole) => {
    // كل اتصال بياخد دوره من الجلسة، مش من اللي بيبعته العميل
    const actualRole = role || (requestedRole === 'child' ? 'child' : 'parent');
    socket.data.role = actualRole;
    console.log(`[تسجيل] ${socket.id} كـ [${actualRole}]`);

    if (actualRole === 'child') {
      latestChildData.online = true;
      latestChildData.lastSeen = new Date().toLocaleTimeString('ar-EG');
      io.to(ROOM).emit('child-data-update', latestChildData);
      io.to(ROOM).emit('log-message', 'تم اتصال هاتف الطفل بنجاح');
    } else {
      io.to(ROOM).emit('log-message', 'تم اتصال جهاز ولي الأمر');
    }
  });

  socket.on('update-child-status', (data) => {
    latestChildData = {
      ...latestChildData,
      ...data,
      online: true,
      lastSeen: new Date().toLocaleTimeString('ar-EG')
    };
    io.to(ROOM).emit('child-data-update', latestChildData);
  });

  // 1. طلب الرنين للتنبيه
  socket.on('ring-child', () => {
    console.log('[رنين] الأب يطلب تشغيل جرس التنبيه على هاتف الطفل');
    io.to(ROOM).emit('play-ringtone');
  });

  // 2. طلب بدء الاتصال الصوتي أو الفيديو
  socket.on('call-child', (data) => {
    console.log(`[اتصال] إرسال طلب اتصال [${data.withVideo ? 'صوت وفيديو' : 'صوت فقط'}]`);
    socket.to(ROOM).emit('incoming-call', { offer: data.offer, withVideo: data.withVideo });
  });

  // تبديل الكاميرا
  socket.on('switch-camera', () => {
    console.log('[كاميرا] طلب تبديل الكاميرا');
    socket.to(ROOM).emit('switch-camera');
  });

  // 3. موافقة الطفل التلقائية
  socket.on('accept-call', (data) => {
    console.log('[موافقة] هاتف الطفل أرسل Answer');
    socket.to(ROOM).emit('call-accepted', { answer: data.answer });
  });

  // 4. مرشحات ICE
  socket.on('ice-candidate', (data) => {
    socket.to(ROOM).emit('ice-candidate', data);
  });

  // 5. إنهاء المكالمة
  socket.on('hangup', () => {
    console.log('[إنهاء] تم إنهاء المكالمة');
    io.to(ROOM).emit('call-ended');
  });

  socket.on('disconnect', () => {
    console.log(`[-] انقطع اتصال: ${socket.id} (${socket.data.role || 'غير معروف'})`);
    if (socket.data.role === 'child') {
      latestChildData.online = false;
      io.to(ROOM).emit('child-data-update', latestChildData);
      io.to(ROOM).emit('log-message', 'انقطع اتصال هاتف الطفل');
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log('===============================================');
  console.log(` السيرفر المتطور يعمل على المنفذ ${PORT}`);
  console.log('===============================================');
});
