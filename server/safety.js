const crypto = require('crypto');

const SERVER_SECRET = process.env.SERVER_SECRET || 'truestranger-dev-secret-change-in-prod';
const BLOCK_LINKS = (process.env.BLOCK_LINKS ?? 'true') === 'true';
const BLOCK_PHONE_NUMBERS = (process.env.BLOCK_PHONE_NUMBERS ?? 'true') === 'true';

// Common abusive words (English + Banglish + Bengali) - keeps chats respectful
const BANNED_WORDS = [
  'madarchod', 'banchod', 'behenchod', 'khanki', 'magi', 'chuda', 'chudi',
  'chodna', 'chudbo', 'chudai', 'haramjada', 'haramzadi', 'kuttar baccha',
  'shuarer baccha', 'suorer baccha', 'bessa', 'beshya', 'randi', 'hijra',
  'motherfucker', 'fuck you', 'bitch', 'slut', 'whore', 'bastard', 'dickhead',
  'মাদারচোদ', 'বানচোদ', 'খানকি', 'মাগি', 'চোদনা', 'হারামজাদা', 'কুত্তার বাচ্চা', 'বেশ্যা'
];

const URL_REGEX = /(https?:\/\/|www\.|[a-z0-9-]+\.(com|net|org|bd|xyz|io|me|gg|t\.me|wa\.me|fb\.com|instagram\.com))\S*/gi;
const BD_PHONE_REGEX = /(?:\+?88)?01[3-9]\d[\s-]?\d{3}[\s-]?\d{4}/g;

function sha256(value) {
  return crypto.createHmac('sha256', SERVER_SECRET).update(String(value)).digest('hex');
}

function hashIp(rawIp) {
  const cleaned = String(rawIp || 'unknown').split(',')[0].trim();
  return sha256(`ip:${cleaned}`);
}

function generateAnonId() {
  return 'u_' + crypto.randomBytes(10).toString('hex');
}

function generateRecoveryKey() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const part = (len) => {
    let out = '';
    const bytes = crypto.randomBytes(len);
    for (let i = 0; i < len; i++) out += alphabet[bytes[i] % alphabet.length];
    return out;
  };
  return `TS-${part(4)}-${part(4)}-${part(4)}`;
}

function generateStrangerCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const part = (len) => {
    let out = '';
    const bytes = crypto.randomBytes(len);
    for (let i = 0; i < len; i++) out += alphabet[bytes[i] % alphabet.length];
    return out;
  };
  return `STR-${part(4)}-${part(4)}`;
}

function normalizeTag(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[<>"'`]/g, '')
    .slice(0, 28);
}

function normalizeTagList(list, maxItems = 6) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const result = [];
  for (const item of list) {
    const clean = normalizeTag(item);
    const key = clean.toLowerCase();
    if (clean && !seen.has(key)) {
      seen.add(key);
      result.push(clean);
      if (result.length >= maxItems) break;
    }
  }
  return result;
}

function sanitizeMessage(raw) {
  if (typeof raw !== 'string') return { ok: false, reason: 'Invalid message.' };
  let text = raw.replace(/\r\n/g, '\n').trim();
  if (!text) return { ok: false, reason: 'Empty message.' };
  if (text.length > 600) {
    text = text.slice(0, 600);
  }

  if (BLOCK_LINKS && URL_REGEX.test(text)) {
    URL_REGEX.lastIndex = 0;
    return { ok: false, reason: 'নিরাপত্তার জন্য লিংক পাঠানো বন্ধ রাখা হয়েছে।' };
  }
  URL_REGEX.lastIndex = 0;

  if (BLOCK_PHONE_NUMBERS && BD_PHONE_REGEX.test(text)) {
    BD_PHONE_REGEX.lastIndex = 0;
    return { ok: false, reason: 'প্রাইভেসির জন্য ফোন নম্বর শেয়ার করা যাবে না।' };
  }
  BD_PHONE_REGEX.lastIndex = 0;

  const lower = text.toLowerCase();
  for (const bad of BANNED_WORDS) {
    if (lower.includes(bad)) {
      return { ok: false, reason: 'অশালীন ভাষা ব্যবহার করা যাবে না।' };
    }
  }

  return { ok: true, text };
}

class SocketRateLimiter {
  constructor({ maxTokens = 8, refillPerSec = 2 } = {}) {
    this.maxTokens = maxTokens;
    this.refillPerSec = refillPerSec;
    this.buckets = new Map();
  }

  allow(key, cost = 1) {
    const now = Date.now();
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { tokens: this.maxTokens, last: now };
      this.buckets.set(key, bucket);
    }
    const elapsedSec = (now - bucket.last) / 1000;
    bucket.tokens = Math.min(this.maxTokens, bucket.tokens + elapsedSec * this.refillPerSec);
    bucket.last = now;

    if (bucket.tokens >= cost) {
      bucket.tokens -= cost;
      return true;
    }
    return false;
  }

  cleanup(key) {
    this.buckets.delete(key);
  }
}

function computeTrustSummary(user) {
  const pos = user.positive_count || 0;
  const neg = user.negative_count || 0;
  const totalVotes = pos + neg;
  const score = totalVotes === 0 ? null : Math.round((pos / totalVotes) * 100);
  const genderReports = user.gender_report_count || 0;

  let badge = 'new';
  let label = 'New User';
  if (totalVotes >= 3) {
    if (score >= 85 && genderReports < 3) {
      badge = 'trusted';
      label = 'Trusted';
    } else if (score >= 60) {
      badge = 'neutral';
      label = 'Moderate';
    } else {
      badge = 'risky';
      label = 'Low Trust';
    }
  }

  return {
    positiveCount: pos,
    negativeCount: neg,
    totalVotes,
    totalChats: user.total_chats || 0,
    score, // null if no votes yet, else 0-100
    badge,
    label,
    genderWarning: genderReports >= 3,
    genderReports
  };
}

module.exports = {
  sha256,
  hashIp,
  generateAnonId,
  generateRecoveryKey,
  generateStrangerCode,
  normalizeTag,
  normalizeTagList,
  sanitizeMessage,
  SocketRateLimiter,
  computeTrustSummary
};
