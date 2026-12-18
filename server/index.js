require('dotenv').config();
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const { Server } = require('socket.io');

const db = require('./db');
const { MatchingQueue } = require('./matcher');
const {
  hashIp,
  normalizeTagList,
  sanitizeMessage,
  SocketRateLimiter,
  computeTrustSummary
} = require('./safety');

const PORT = parseInt(process.env.PORT || '3000', 10);
const MIN_MESSAGES_FOR_RATING = parseInt(process.env.MIN_MESSAGES_FOR_RATING || '4', 10);
const PREVIEW_TIMEOUT_MS = 16000;

const app = express();
app.set('trust proxy', 1);

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com'],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'", 'ws:', 'wss:'],
        workerSrc: ["'self'"],
        manifestSrc: ["'self'"]
      }
    }
  })
);

app.use(express.json({ limit: '16kb' }));

// Lightweight built-in gzip + cache middleware for static assets (zero extra dependencies)
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const COMPRESSIBLE_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml'
};
const gzipCache = new Map();

app.use((req, res, next) => {
  if (req.method !== 'GET') return next();
  const acceptEnc = String(req.headers['accept-encoding'] || '');
  if (!acceptEnc.includes('gzip')) return next();

  const reqPath = req.path === '/' ? '/index.html' : req.path;
  const ext = path.extname(reqPath).toLowerCase();
  const mime = COMPRESSIBLE_MIME[ext];
  if (!mime) return next();

  const fullPath = path.resolve(PUBLIC_DIR, '.' + reqPath);
  if (!fullPath.startsWith(PUBLIC_DIR + path.sep)) return next();

  fs.stat(fullPath, (err, stat) => {
    if (err || !stat.isFile()) return next();
    let entry = gzipCache.get(fullPath);
    if (!entry || entry.mtimeMs !== stat.mtimeMs) {
      try {
        const raw = fs.readFileSync(fullPath);
        const gz = zlib.gzipSync(raw, { level: 6 });
        entry = { mtimeMs: stat.mtimeMs, gz, etag: `W/"${stat.size}-${Math.floor(stat.mtimeMs)}"` };
        gzipCache.set(fullPath, entry);
      } catch {
        return next();
      }
    }

    const noCache = reqPath === '/index.html' || reqPath === '/sw.js';
    res.setHeader('Content-Type', mime);
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Vary', 'Accept-Encoding');
    res.setHeader('ETag', entry.etag);
    res.setHeader('Cache-Control', noCache ? 'no-cache' : 'public, max-age=3600');

    if (req.headers['if-none-match'] === entry.etag) {
      return res.status(304).end();
    }
    res.status(200).send(entry.gz);
  });
});

app.use(
  express.static(PUBLIC_DIR, {
    etag: true,
    maxAge: '1h',
    setHeaders(res, filePath) {
      if (filePath.endsWith('index.html') || filePath.endsWith('sw.js')) {
        res.setHeader('Cache-Control', 'no-cache');
      }
    }
  })
);

app.get('/health', async (req, res) => {
  let dbPing = null;
  if (req.query.db === '1') {
    try {
      dbPing = await db.pingDatabase(false);
    } catch {
      dbPing = { ok: false };
    }
  }
  res.json({
    ok: true,
    service: 'TrueStranger',
    storage: db.USE_SUPABASE ? 'supabase' : 'local_json',
    online: io.engine.clientsCount,
    ...(dbPing ? { dbPing } : {})
  });
});

app.get('/config', (_req, res) => {
  res.json({
    appName: 'TrueStranger',
    archive: false,
    minMessagesForRating: MIN_MESSAGES_FOR_RATING,
    previewTimeoutMs: PREVIEW_TIMEOUT_MS
  });
});

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: false },
  maxHttpBufferSize: 16 * 1024,
  pingTimeout: 25000,
  pingInterval: 20000
});

// In-memory ephemeral state (zero chat messages stored anywhere)
const matcher = new MatchingQueue();
const msgRateLimiter = new SocketRateLimiter({ maxTokens: 8, refillPerSec: 2 });
const actionRateLimiter = new SocketRateLimiter({ maxTokens: 10, refillPerSec: 1.5 });

const socketSessions = new Map(); // socketId -> { userId, ipHash, gender, myTags, targetTags, targetGender, recentPartners: Set }
const pendingMatches = new Map(); // matchId -> { id, a, b, matchedTags, accepted: Set, timer }
const activeRooms = new Map();    // roomId -> { id, aSocketId, bSocketId, aUserId, bUserId, aTags, bTags, aGender, bGender, saveVotes: Set, msgCount: number, isCodeRoom: boolean, code?: string }
const socketToRoom = new Map();   // socketId -> roomId
const socketToPending = new Map();// socketId -> matchId
const waitingCodeRooms = new Map(); // code -> { socketId, userId }

function broadcastOnlineCount() {
  io.emit('online:count', io.engine.clientsCount);
}

function getClientIp(socket) {
  const fwd = socket.handshake.headers['x-forwarded-for'];
  if (fwd) return String(fwd).split(',')[0].trim();
  return socket.handshake.address || 'unknown';
}

function rememberPartner(session, partnerUserId) {
  if (!session || !partnerUserId) return;
  session.recentPartners.add(partnerUserId);
  if (session.recentPartners.size > 4) {
    const first = session.recentPartners.values().next().value;
    session.recentPartners.delete(first);
  }
}

async function isUserBanned(user, ipHash) {
  const now = Date.now();
  if (user && user.banned_until && new Date(user.banned_until).getTime() > now) {
    return { banned: true, until: user.banned_until };
  }
  const ipBan = await db.checkIpBan(ipHash);
  if (ipBan) {
    return { banned: true, until: ipBan.banned_until };
  }
  return { banned: false };
}

async function buildPublicCard(userId, fallbackGender = 'any', fallbackTags = []) {
  const user = await db.getUserById(userId);
  if (!user) {
    return {
      gender: fallbackGender,
      tags: fallbackTags,
      trust: computeTrustSummary({})
    };
  }
  return {
    gender: fallbackGender || user.gender || 'any',
    tags: fallbackTags.length ? fallbackTags : user.tags || [],
    trust: computeTrustSummary(user)
  };
}

async function startPreviewHandshake(match) {
  const matchId = 'pm_' + crypto.randomBytes(8).toString('hex');
  const [cardA, cardB] = await Promise.all([
    buildPublicCard(match.a.userId, match.a.myGender, match.a.myTags),
    buildPublicCard(match.b.userId, match.b.myGender, match.b.myTags)
  ]);

  const pending = {
    id: matchId,
    a: { ...match.a, card: cardA },
    b: { ...match.b, card: cardB },
    matchedTags: match.matchedTags,
    accepted: new Set(),
    timer: null
  };

  pending.timer = setTimeout(() => {
    cancelPendingMatch(matchId, 'timeout');
  }, PREVIEW_TIMEOUT_MS);

  pendingMatches.set(matchId, pending);
  socketToPending.set(match.a.socketId, matchId);
  socketToPending.set(match.b.socketId, matchId);

  io.to(match.a.socketId).emit('match:preview', {
    matchId,
    timeoutMs: PREVIEW_TIMEOUT_MS,
    matchedTags: match.matchedTags,
    partner: cardB
  });

  io.to(match.b.socketId).emit('match:preview', {
    matchId,
    timeoutMs: PREVIEW_TIMEOUT_MS,
    matchedTags: match.matchedTags,
    partner: cardA
  });
}

function cancelPendingMatch(matchId, reason = 'skipped', skipperSocketId = null) {
  const pending = pendingMatches.get(matchId);
  if (!pending) return;

  clearTimeout(pending.timer);
  pendingMatches.delete(matchId);
  socketToPending.delete(pending.a.socketId);
  socketToPending.delete(pending.b.socketId);

  const sessA = socketSessions.get(pending.a.socketId);
  const sessB = socketSessions.get(pending.b.socketId);
  rememberPartner(sessA, pending.b.userId);
  rememberPartner(sessB, pending.a.userId);

  io.to(pending.a.socketId).emit('match:preview_cancelled', {
    reason,
    bySelf: skipperSocketId === pending.a.socketId
  });
  io.to(pending.b.socketId).emit('match:preview_cancelled', {
    reason,
    bySelf: skipperSocketId === pending.b.socketId
  });
}

async function promotePendingToRoom(pending) {
  clearTimeout(pending.timer);
  pendingMatches.delete(pending.id);
  socketToPending.delete(pending.a.socketId);
  socketToPending.delete(pending.b.socketId);

  const roomId = 'rm_' + crypto.randomBytes(8).toString('hex');
  const room = {
    id: roomId,
    aSocketId: pending.a.socketId,
    bSocketId: pending.b.socketId,
    aUserId: pending.a.userId,
    bUserId: pending.b.userId,
    aCard: pending.a.card,
    bCard: pending.b.card,
    matchedTags: pending.matchedTags,
    saveVotes: new Set(),
    msgCount: 0,
    isCodeRoom: false
  };

  activeRooms.set(roomId, room);
  socketToRoom.set(pending.a.socketId, roomId);
  socketToRoom.set(pending.b.socketId, roomId);

  const sockA = io.sockets.sockets.get(pending.a.socketId);
  const sockB = io.sockets.sockets.get(pending.b.socketId);
  if (sockA) sockA.join(roomId);
  if (sockB) sockB.join(roomId);

  await Promise.all([
    db.incrementTotalChats(pending.a.userId),
    db.incrementTotalChats(pending.b.userId)
  ]).catch(() => {});

  io.to(pending.a.socketId).emit('chat:started', {
    roomId,
    isCodeRoom: false,
    matchedTags: pending.matchedTags,
    partner: pending.b.card
  });

  io.to(pending.b.socketId).emit('chat:started', {
    roomId,
    isCodeRoom: false,
    matchedTags: pending.matchedTags,
    partner: pending.a.card
  });
}

function endRoom(roomId, endedBySocketId, reason = 'ended') {
  const room = activeRooms.get(roomId);
  if (!room) return;

  activeRooms.delete(roomId);
  socketToRoom.delete(room.aSocketId);
  socketToRoom.delete(room.bSocketId);

  const sockA = io.sockets.sockets.get(room.aSocketId);
  const sockB = io.sockets.sockets.get(room.bSocketId);
  if (sockA) sockA.leave(roomId);
  if (sockB) sockB.leave(roomId);

  const sessA = socketSessions.get(room.aSocketId);
  const sessB = socketSessions.get(room.bSocketId);
  if (!room.isCodeRoom) {
    rememberPartner(sessA, room.bUserId);
    rememberPartner(sessB, room.aUserId);
  }

  const baseCanRate = !room.isCodeRoom && room.msgCount >= MIN_MESSAGES_FOR_RATING;
  const aIsReporter = reason === 'reported' && endedBySocketId === room.aSocketId;
  const bIsReporter = reason === 'reported' && endedBySocketId === room.bSocketId;
  const canRateA = !room.isCodeRoom && (baseCanRate || aIsReporter);
  const canRateB = !room.isCodeRoom && (baseCanRate || bIsReporter);

  io.to(room.aSocketId).emit('chat:ended', {
    reason,
    bySelf: endedBySocketId === room.aSocketId,
    canRate: canRateA,
    quickReport: aIsReporter,
    partnerId: canRateA ? room.bUserId : null,
    partnerCard: room.bCard
  });

  io.to(room.bSocketId).emit('chat:ended', {
    reason,
    bySelf: endedBySocketId === room.bSocketId,
    canRate: canRateB,
    quickReport: bIsReporter,
    partnerId: canRateB ? room.aUserId : null,
    partnerCard: room.aCard
  });
}

function cleanupWaitingCode(socketId) {
  for (const [code, waiter] of waitingCodeRooms.entries()) {
    if (waiter.socketId === socketId) {
      waitingCodeRooms.delete(code);
    }
  }
}

io.on('connection', (socket) => {
  const ipHash = hashIp(getClientIp(socket));
  broadcastOnlineCount();

  // 1. Initialize or fetch anonymous profile
  socket.on('auth:init', async ({ userId } = {}, ack) => {
    try {
      let user = userId ? await db.getUserById(userId) : null;
      let newRecoveryKey = null;

      if (!user) {
        const created = await db.createAnonUser();
        user = created.user;
        newRecoveryKey = created.recoveryKey;
      }

      const banStatus = await isUserBanned(user, ipHash);
      socketSessions.set(socket.id, {
        userId: user.id,
        ipHash,
        myGender: user.gender || 'any',
        myTags: user.tags || [],
        targetGender: 'any',
        targetTags: [],
        recentPartners: new Set()
      });

      const savedCodes = await db.getUserStrangerCodes(user.id);
      const formattedCodes = savedCodes.map((c) => ({
        code: c.code,
        partnerTags: c.user_a === user.id ? c.label_b : c.label_a,
        createdAt: c.created_at
      }));

      if (typeof ack === 'function') {
        ack({
          ok: true,
          userId: user.id,
          newRecoveryKey,
          gender: user.gender,
          tags: user.tags || [],
          trust: computeTrustSummary(user),
          banned: banStatus.banned,
          bannedUntil: banStatus.until || null,
          savedCodes: formattedCodes
        });
      }
    } catch (err) {
      console.error('[auth:init]', err);
      if (typeof ack === 'function') ack({ ok: false, reason: 'সার্ভার ত্রুটি হয়েছে, আবার চেষ্টা করো।' });
    }
  });

  // 2. Restore anonymous profile using Recovery Key
  socket.on('auth:restore', async ({ recoveryKey } = {}, ack) => {
    try {
      if (!actionRateLimiter.allow(socket.id, 2)) {
        if (typeof ack === 'function') ack({ ok: false, reason: 'একটু অপেক্ষা করে চেষ্টা করো।' });
        return;
      }
      const user = await db.restoreByRecoveryKey(recoveryKey);
      if (!user) {
        if (typeof ack === 'function') ack({ ok: false, reason: 'রিকাভারি কোডটি সঠিক নয়।' });
        return;
      }

      const banStatus = await isUserBanned(user, ipHash);
      socketSessions.set(socket.id, {
        userId: user.id,
        ipHash,
        myGender: user.gender || 'any',
        myTags: user.tags || [],
        targetGender: 'any',
        targetTags: [],
        recentPartners: new Set()
      });

      const savedCodes = await db.getUserStrangerCodes(user.id);
      const formattedCodes = savedCodes.map((c) => ({
        code: c.code,
        partnerTags: c.user_a === user.id ? c.label_b : c.label_a,
        createdAt: c.created_at
      }));

      if (typeof ack === 'function') {
        ack({
          ok: true,
          userId: user.id,
          gender: user.gender,
          tags: user.tags || [],
          trust: computeTrustSummary(user),
          banned: banStatus.banned,
          bannedUntil: banStatus.until || null,
          savedCodes: formattedCodes
        });
      }
    } catch (err) {
      console.error('[auth:restore]', err);
      if (typeof ack === 'function') ack({ ok: false, reason: 'রিস্টোর করা যায়নি।' });
    }
  });

  // 3. Start searching for a TrueStranger match
  socket.on('match:start', async (payload = {}, ack) => {
    try {
      const session = socketSessions.get(socket.id);
      if (!session) {
        if (typeof ack === 'function') ack({ ok: false, reason: 'সেশন পাওয়া যায়নি, পেজ রিলোড দাও।' });
        return;
      }
      if (!actionRateLimiter.allow(socket.id, 1)) {
        if (typeof ack === 'function') ack({ ok: false, reason: 'খুব দ্রুত রিকোয়েস্ট পাঠাচ্ছো, একটু অপেক্ষা করো।' });
        return;
      }

      const user = await db.getUserById(session.userId);
      const banStatus = await isUserBanned(user, session.ipHash);
      if (banStatus.banned) {
        if (typeof ack === 'function') {
          ack({ ok: false, reason: 'একাধিক রিপোর্টের কারণে তোমার অ্যাকাউন্ট সাময়িকভাবে ব্যান করা হয়েছে।' });
        }
        return;
      }

      // Clean any existing state
      cleanupWaitingCode(socket.id);
      if (socketToRoom.has(socket.id)) endRoom(socketToRoom.get(socket.id), socket.id, 'left');
      if (socketToPending.has(socket.id)) cancelPendingMatch(socketToPending.get(socket.id), 'skipped', socket.id);

      const myGender = ['male', 'female', 'any'].includes(payload.myGender) ? payload.myGender : 'any';
      let targetGender = ['male', 'female', 'any'].includes(payload.targetGender) ? payload.targetGender : 'any';
      const myTags = normalizeTagList(payload.myTags, 6);
      const targetTags = normalizeTagList(payload.targetTags, 6);

      // Anti-fake-gender enforcement: if user has >= 3 fake gender reports, lock their targetGender filter to 'any'
      if ((user.gender_report_count || 0) >= 3) {
        targetGender = 'any';
      }

      session.myGender = myGender;
      session.myTags = myTags;
      session.targetGender = targetGender;
      session.targetTags = targetTags;

      await db.updateUserProfile(session.userId, { gender: myGender, tags: myTags });

      matcher.add({
        socketId: socket.id,
        userId: session.userId,
        myGender,
        myTags,
        targetGender,
        targetTags,
        recentPartners: session.recentPartners
      });

      if (typeof ack === 'function') ack({ ok: true, queueSize: matcher.size() });

      const match = matcher.findBestMatchFor(socket.id);
      if (match) {
        await startPreviewHandshake(match);
      }
    } catch (err) {
      console.error('[match:start]', err);
      if (typeof ack === 'function') ack({ ok: false, reason: 'ম্যাচিং শুরু করা যায়নি।' });
    }
  });

  // 4. Widen search to All Bangladesh
  socket.on('match:widen', async (_payload, ack) => {
    const widened = matcher.widen(socket.id);
    if (typeof ack === 'function') ack({ ok: Boolean(widened) });
    if (widened) {
      const match = matcher.findBestMatchFor(socket.id);
      if (match) await startPreviewHandshake(match);
    }
  });

  socket.on('match:cancel', () => {
    matcher.removeBySocket(socket.id);
    cleanupWaitingCode(socket.id);
  });

  // 5. Pre-Chat Preview Popup decision (Accept or Skip)
  socket.on('match:decision', async ({ matchId, accept } = {}) => {
    const pending = pendingMatches.get(matchId);
    if (!pending) return;
    if (pending.a.socketId !== socket.id && pending.b.socketId !== socket.id) return;

    if (!accept) {
      cancelPendingMatch(matchId, 'skipped', socket.id);
      return;
    }

    pending.accepted.add(socket.id);
    const otherSocketId = pending.a.socketId === socket.id ? pending.b.socketId : pending.a.socketId;
    io.to(otherSocketId).emit('match:partner_accepted');

    if (pending.accepted.size === 2) {
      await promotePendingToRoom(pending);
    }
  });

  // 6. Ephemeral Chat Messaging (RAM only, never saved)
  socket.on('chat:message', ({ text } = {}, ack) => {
    const roomId = socketToRoom.get(socket.id);
    if (!roomId) return;
    const room = activeRooms.get(roomId);
    if (!room) return;

    if (!msgRateLimiter.allow(socket.id, 1)) {
      if (typeof ack === 'function') ack({ ok: false, reason: 'একটু ধীরে মেসেজ পাঠাও (স্প্যাম প্রটেকশন)।' });
      return;
    }

    const clean = sanitizeMessage(text);
    if (!clean.ok) {
      if (typeof ack === 'function') ack({ ok: false, reason: clean.reason });
      return;
    }

    room.msgCount += 1;
    const otherSocketId = room.aSocketId === socket.id ? room.bSocketId : room.aSocketId;

    io.to(otherSocketId).emit('chat:message', {
      text: clean.text,
      ts: Date.now()
    });

    if (typeof ack === 'function') ack({ ok: true, text: clean.text, ts: Date.now() });
  });

  socket.on('chat:typing', ({ typing } = {}) => {
    const roomId = socketToRoom.get(socket.id);
    if (!roomId) return;
    const room = activeRooms.get(roomId);
    if (!room) return;
    const otherSocketId = room.aSocketId === socket.id ? room.bSocketId : room.aSocketId;
    io.to(otherSocketId).emit('chat:typing', { typing: Boolean(typing) });
  });

  // 7. Mutual "Save Stranger" -> Unlocks Stranger Code when BOTH tick
  socket.on('chat:toggle_save', async ({ save } = {}, ack) => {
    try {
      const roomId = socketToRoom.get(socket.id);
      if (!roomId) return;
      const room = activeRooms.get(roomId);
      if (!room || room.isCodeRoom) return;

      if (save) {
        room.saveVotes.add(socket.id);
      } else {
        room.saveVotes.delete(socket.id);
      }

      const otherSocketId = room.aSocketId === socket.id ? room.bSocketId : room.aSocketId;
      io.to(otherSocketId).emit('chat:partner_save_state', { wantsSave: Boolean(save) });

      if (room.saveVotes.size === 2) {
        const labelA = (room.aCard.tags || []).slice(0, 3).join(', ') || 'Bangladesh';
        const labelB = (room.bCard.tags || []).slice(0, 3).join(', ') || 'Bangladesh';
        const record = await db.createOrGetStrangerCode(room.aUserId, room.bUserId, labelA, labelB);

        io.to(room.aSocketId).emit('chat:code_unlocked', {
          code: record.code,
          partnerTags: labelB
        });
        io.to(room.bSocketId).emit('chat:code_unlocked', {
          code: record.code,
          partnerTags: labelA
        });
      }

      if (typeof ack === 'function') ack({ ok: true, saved: Boolean(save) });
    } catch (err) {
      console.error('[chat:toggle_save]', err);
      if (typeof ack === 'function') ack({ ok: false });
    }
  });

  socket.on('chat:end', () => {
    const roomId = socketToRoom.get(socket.id);
    if (roomId) endRoom(roomId, socket.id, 'ended');
  });

  socket.on('chat:report', () => {
    const roomId = socketToRoom.get(socket.id);
    if (roomId) endRoom(roomId, socket.id, 'reported');
  });

  // 8. Post-Chat Binance-Style Rating & Gender/Harassment Report
  socket.on('rating:submit', async ({ partnerId, vote, fakeGender, harassment } = {}, ack) => {
    try {
      const session = socketSessions.get(socket.id);
      if (!session || !partnerId) {
        if (typeof ack === 'function') ack({ ok: false, reason: 'অবৈধ রিকোয়েস্ট।' });
        return;
      }

      const result = await db.submitRating({
        raterId: session.userId,
        targetId: partnerId,
        vote,
        fakeGender: Boolean(fakeGender),
        harassment: Boolean(harassment)
      });

      if (result.ok && result.autoBanned) {
        // Also IP-ban if that user is currently connected
        for (const [, s] of socketSessions.entries()) {
          if (s.userId === partnerId) {
            await db.banIpHash(s.ipHash, 24, 'harassment_threshold');
            break;
          }
        }
      }

      if (typeof ack === 'function') {
        ack({
          ok: result.ok,
          reason: result.reason || null
        });
      }
    } catch (err) {
      console.error('[rating:submit]', err);
      if (typeof ack === 'function') ack({ ok: false, reason: 'ফিডব্যাক সেভ করা যায়নি।' });
    }
  });

  // 9. Reconnect via Mutual Stranger Code (Private Ephemeral Room)
  socket.on('code:join', async ({ code } = {}, ack) => {
    try {
      const session = socketSessions.get(socket.id);
      if (!session) {
        if (typeof ack === 'function') ack({ ok: false, reason: 'সেশন পাওয়া যায়নি।' });
        return;
      }

      const cleaned = String(code || '').trim().toUpperCase();
      const record = await db.getStrangerCode(cleaned);
      if (!record) {
        if (typeof ack === 'function') ack({ ok: false, reason: 'এই স্ট্রেঞ্জার কোডটি পাওয়া যায়নি বা মুছে ফেলা হয়েছে।' });
        return;
      }

      if (record.user_a !== session.userId && record.user_b !== session.userId) {
        if (typeof ack === 'function') ack({ ok: false, reason: 'এই কোডটি তোমার অ্যাকাউন্টের সাথে যুক্ত নয়।' });
        return;
      }

      matcher.removeBySocket(socket.id);
      if (socketToRoom.has(socket.id)) endRoom(socketToRoom.get(socket.id), socket.id, 'left');

      const existingWaiter = waitingCodeRooms.get(cleaned);
      if (existingWaiter && existingWaiter.socketId !== socket.id) {
        waitingCodeRooms.delete(cleaned);

        const [cardA, cardB] = await Promise.all([
          buildPublicCard(existingWaiter.userId),
          buildPublicCard(session.userId)
        ]);

        const roomId = 'cr_' + crypto.randomBytes(8).toString('hex');
        const room = {
          id: roomId,
          aSocketId: existingWaiter.socketId,
          bSocketId: socket.id,
          aUserId: existingWaiter.userId,
          bUserId: session.userId,
          aCard: cardA,
          bCard: cardB,
          matchedTags: ['Saved Stranger'],
          saveVotes: new Set(),
          msgCount: 0,
          isCodeRoom: true,
          code: cleaned
        };

        activeRooms.set(roomId, room);
        socketToRoom.set(existingWaiter.socketId, roomId);
        socketToRoom.set(socket.id, roomId);

        const sockA = io.sockets.sockets.get(existingWaiter.socketId);
        if (sockA) sockA.join(roomId);
        socket.join(roomId);

        io.to(existingWaiter.socketId).emit('chat:started', {
          roomId,
          isCodeRoom: true,
          code: cleaned,
          matchedTags: ['Saved Stranger'],
          partner: cardB
        });
        io.to(socket.id).emit('chat:started', {
          roomId,
          isCodeRoom: true,
          code: cleaned,
          matchedTags: ['Saved Stranger'],
          partner: cardA
        });

        if (typeof ack === 'function') ack({ ok: true, status: 'connected' });
      } else {
        waitingCodeRooms.set(cleaned, { socketId: socket.id, userId: session.userId });
        if (typeof ack === 'function') ack({ ok: true, status: 'waiting', code: cleaned });
      }
    } catch (err) {
      console.error('[code:join]', err);
      if (typeof ack === 'function') ack({ ok: false, reason: 'কোড দিয়ে কানেক্ট করা যায়নি।' });
    }
  });

  // 10. Permanently Burn / Delete a Stranger Code
  socket.on('code:burn', async ({ code } = {}, ack) => {
    try {
      const session = socketSessions.get(socket.id);
      if (!session) return;
      const result = await db.burnStrangerCode(code, session.userId);
      if (result.ok) {
        waitingCodeRooms.delete(result.code);
      }
      if (typeof ack === 'function') ack(result);
    } catch (err) {
      console.error('[code:burn]', err);
      if (typeof ack === 'function') ack({ ok: false, reason: 'কোড ডিলিট করা যায়নি।' });
    }
  });

  socket.on('disconnect', () => {
    matcher.removeBySocket(socket.id);
    cleanupWaitingCode(socket.id);

    if (socketToPending.has(socket.id)) {
      cancelPendingMatch(socketToPending.get(socket.id), 'disconnected', socket.id);
    }
    if (socketToRoom.has(socket.id)) {
      endRoom(socketToRoom.get(socket.id), socket.id, 'disconnected');
    }

    msgRateLimiter.cleanup(socket.id);
    actionRateLimiter.cleanup(socket.id);
    socketSessions.delete(socket.id);
    broadcastOnlineCount();
  });
});

server.listen(PORT, () => {
  console.log(`\n🚀 TrueStranger running at http://localhost:${PORT}`);
  console.log(`📦 Storage mode: ${db.USE_SUPABASE ? 'Supabase PostgreSQL' : 'Local JSON (E:\\TrueStranger\\data\\store.json)'}`);
});
