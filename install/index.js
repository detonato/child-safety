const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const crypto = require('crypto');

// ===== 0) التحكم في الوصول =====
// كلمة سر لوحة ولي الأمر بتيجي من متغير البيئة DASH_PASSWORD، مش من الكود.
const DASH_PASSWORD = process.env.DASH_PASSWORD || '';
// مفتاح هاتف الطفل: من البيئة لو موجود، وإلا بيتولد تلقائيًا من كلمة السر
const CHILD_KEY = process.env.CHILD_KEY || crypto
  .createHmac('sha256', DASH_PASSWORD || 'no-password-set')
  .update('child-device-key')
  .digest('hex');

if (!DASH_PASSWORD) {
  const msg = 'FATAL: متغير البيئة DASH_PASSWORD مش موجود، فالسيرفر مش هيشتغل. '
    + 'لازم المشغل يقرا كلمة السر من ملف server\\.env ويحطها في البيئة قبل تشغيل node.';
  console.error(msg);
  try {
    require('fs').writeFileSync(path.join(__dirname, 'server-error.log'), msg + '\n');
  } catch (e) {}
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
  if (roleOf(req)) return true;
  try {
    const url = new URL(req.url, 'http://localhost');
    return safeEqual(url.searchParams.get('key') || '', CHILD_KEY);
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

// ===== 1) تسجيل الدخول ومفتاح هاتف الطفل =====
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

// التطبيق بيبعت مفتاح هاتف الطفل هنا مرة واحدة، والسيرفر بيحوله لكوكي جلسة
app.post('/child-auth', express.json({ limit: '2kb' }), (req, res) => {
  const key = (req.body && req.body.key) || '';
  if (!safeEqual(String(key), CHILD_KEY)) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  res.setHeader('Set-Cookie', sessionCookie(CHILD_TOKEN));
  res.json({ ok: true });
});

// ===== 2) بوابة على كل صفحة ومسار =====
const CHILD_PATHS = new Set(['/child.html']);

app.use((req, res, next) => {
  const role = roleOf(req);
  const p = req.path;

  if (role === 'parent') return next();
  if (role === 'child') {
    if (CHILD_PATHS.has(p) || p.startsWith('/socket.io')) return next();
    return res.status(403).type('text').send('غير مصرح');
  }

  // هاتف الطفل ممكن يدخل أول مرة بالمفتاح في الرابط، وبعدها الكوكي هو اللي بيفتح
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

// رابط هاتف الطفل: لولي الأمر بس
app.get('/api/child-link', (req, res) => {
  if (roleOf(req) !== 'parent') return res.status(401).json({ error: 'unauthorized' });
  const proto = req.protocol || 'http';
  res.json({ url: `${proto}://${req.get('host')}/child.html?key=${CHILD_KEY}` });
});

app.use(express.static(path.join(__dirname, 'public')));

const PARENTS_ROOM = 'parents-room';
const children = new Map(); // childId -> { id, name, online, battery, location, lastSeen, socketId }

function getChildrenList() {
  return Array.from(children.values()).map(({ socketId, ...publicData }) => publicData);
}

function broadcastChildrenUpdate() {
  io.to(PARENTS_ROOM).emit('children-update', getChildrenList());
}

function resolveTargetChild(requestedChildId) {
  if (requestedChildId && children.has(requestedChildId)) {
    return children.get(requestedChildId);
  }
  for (const child of children.values()) {
    if (child.online) return child;
  }
  return null;
}

function registerChild(socket, payload = {}) {
  const id = (payload.id && String(payload.id).trim()) || 'default-child';
  const name = (payload.name && String(payload.name).trim()) || 'طفل 1';
  const existing = children.get(id) || {};

  socket.data.role = 'child';
  socket.data.childId = id;

  const updated = {
    id,
    name,
    online: true,
    battery: existing.battery ?? null,
    location: existing.location ?? null,
    lastSeen: new Date().toLocaleTimeString('ar-EG'),
    socketId: socket.id
  };

  children.set(id, updated);
  console.log(`[تسجيل طفل] ${name} (${id}) عبر ${socket.id}`);
  broadcastChildrenUpdate();
  io.to(PARENTS_ROOM).emit('log-message', `تم اتصال هاتف: ${name}`);
}

io.on('connection', (socket) => {
  // الدور بييجي من الجلسة المسجلة، مش من اللي العميل بيبعته
  socket.data.role = roleOf(socket.request);
  console.log(`[+] جهاز جديد انضم: ${socket.id} (${socket.data.role || 'غير معروف'})`);

  socket.on('register', (role) => {
    const sessionRole = roleOf(socket.request);
    if (role === 'parent' && sessionRole === 'parent') {
      socket.data.role = 'parent';
      socket.join(PARENTS_ROOM);
      console.log(`[تسجيل أب] ${socket.id}`);
      socket.emit('children-update', getChildrenList());
      socket.emit('log-message', 'تم اتصال لوحة تحكم ولي الأمر بنجاح');
    } else if (role === 'child' && sessionRole === 'child') {
      registerChild(socket);
    } else {
      socket.emit('log-message', 'غير مصرح بهذا الدور');
    }
  });

  socket.on('register-child', (data) => {
    if (roleOf(socket.request) !== 'child') {
      socket.emit('log-message', 'غير مصرح');
      return;
    }
    registerChild(socket, data);
  });

  socket.on('update-child-status', (data) => {
    const id = socket.data.childId || 'default-child';
    const existing = children.get(id) || { id, name: 'طفل 1' };
    const updated = {
      ...existing,
      ...data,
      id,
      name: (data && data.name && String(data.name).trim()) || existing.name,
      online: true,
      lastSeen: new Date().toLocaleTimeString('ar-EG'),
      socketId: socket.id
    };
    children.set(id, updated);
    broadcastChildrenUpdate();
  });

  // 1. طلب الرنين للتنبيه لطفل محدد
  socket.on('ring-child', (data = {}) => {
    if (socket.data.role !== 'parent') return;
    const target = resolveTargetChild(data.childId);
    if (!target || !target.online) {
      socket.emit('log-message', 'تعذر الرنين: هاتف الطفل غير متصل حالياً');
      return;
    }
    console.log(`[رنين] الأب يطلب تشغيل جرس التنبيه على هاتف: ${target.name}`);
    io.to(target.socketId).emit('play-ringtone');
  });

  // 2. طلب بدء الاتصال الصوتي أو الفيديو لطفل محدد
  socket.on('call-child', (data = {}) => {
    if (socket.data.role !== 'parent') return;
    const target = resolveTargetChild(data.childId);
    if (!target || !target.online) {
      socket.emit('log-message', 'تعذر الاتصال: هاتف الطفل المحدد غير متصل حالياً');
      socket.emit('call-ended', { childId: data.childId });
      return;
    }
    console.log(`[اتصال] إرسال طلب اتصال [${data.withVideo ? 'صوت وفيديو' : 'صوت فقط'}] إلى: ${target.name}`);
    io.to(target.socketId).emit('incoming-call', {
      offer: data.offer,
      withVideo: data.withVideo
    });
  });

  // تبديل الكاميرا لطفل محدد
  socket.on('switch-camera', (data = {}) => {
    if (socket.data.role !== 'parent') return;
    const target = resolveTargetChild(data.childId);
    if (!target || !target.online) return;
    console.log(`[كاميرا] طلب تبديل الكاميرا على هاتف: ${target.name}`);
    io.to(target.socketId).emit('switch-camera');
  });

  // 3. موافقة الطفل التلقائية
  socket.on('accept-call', (data = {}) => {
    const childId = socket.data.childId || 'default-child';
    const child = children.get(childId);
    console.log(`[موافقة] هاتف (${child ? child.name : childId}) أرسل Answer`);
    io.to(PARENTS_ROOM).emit('call-accepted', {
      childId,
      answer: data.answer
    });
  });

  // 4. مرشحات ICE بين الأب والطفل المحدد
  socket.on('ice-candidate', (data = {}) => {
    if (!data || !data.candidate) return;
    if (socket.data.role === 'parent') {
      const target = resolveTargetChild(data.childId);
      if (target && target.online) {
        io.to(target.socketId).emit('ice-candidate', { candidate: data.candidate });
      }
    } else {
      io.to(PARENTS_ROOM).emit('ice-candidate', {
        childId: socket.data.childId || 'default-child',
        candidate: data.candidate
      });
    }
  });

  // 5. إنهاء المكالمة
  socket.on('hangup', (data = {}) => {
    if (socket.data.role === 'parent') {
      const target = resolveTargetChild(data.childId);
      console.log(`[إنهاء] الأب أنهى المكالمة مع: ${target ? target.name : 'الطفل'}`);
      if (target && target.online) {
        io.to(target.socketId).emit('call-ended');
      }
    } else {
      io.to(PARENTS_ROOM).emit('call-ended', {
        childId: socket.data.childId || 'default-child'
      });
    }
  });

  // حذف ملف طفل غير متصل من القائمة إذا أراد الأب
  socket.on('remove-child', (data = {}) => {
    if (socket.data.role !== 'parent') return;
    if (data.childId && children.has(data.childId)) {
      const removed = children.get(data.childId);
      if (!removed.online) {
        children.delete(data.childId);
        broadcastChildrenUpdate();
        io.to(PARENTS_ROOM).emit('log-message', `تمت إزالة ${removed.name} من القائمة`);
      }
    }
  });

  socket.on('disconnect', () => {
    console.log(`[-] انقطع اتصال: ${socket.id} (${socket.data.role || 'غير معروف'})`);
    if (socket.data.role === 'child' && socket.data.childId) {
      const child = children.get(socket.data.childId);
      if (child && child.socketId === socket.id) {
        child.online = false;
        child.lastSeen = new Date().toLocaleTimeString('ar-EG');
        children.set(child.id, child);
        broadcastChildrenUpdate();
        io.to(PARENTS_ROOM).emit('log-message', `انقطع اتصال هاتف: ${child.name}`);
      }
    }
  });
});

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '0.0.0.0';
let retriedLocalhost = false;

server.on('listening', () => {
  const addr = server.address();
  console.log(`===============================================`);
  console.log(` السيرفر المتطور (متعدد الأطفال) يعمل على ${addr.address}:${addr.port}`);
  console.log(`===============================================`);
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE' && !retriedLocalhost && HOST === '0.0.0.0') {
    retriedLocalhost = true;
    console.log(`[!] المنفذ ${PORT} مشغول على الشبكة المحلية، جاري التشغيل على 127.0.0.1:${PORT}...`);
    server.listen(PORT, '127.0.0.1');
  } else {
    throw err;
  }
});

server.listen(PORT, HOST);
