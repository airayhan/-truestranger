const fs = require('fs');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');
const {
  sha256,
  generateAnonId,
  generateRecoveryKey,
  generateStrangerCode,
  normalizeTagList
} = require('./safety');

const SUPABASE_URL = process.env.SUPABASE_URL || '';
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const AUTO_BAN_REPORT_THRESHOLD = parseInt(process.env.AUTO_BAN_REPORT_THRESHOLD || '5', 10);

const USE_SUPABASE = Boolean(SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY);
const supabase = USE_SUPABASE
  ? createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false }
    })
  : null;

// Local JSON fallback for instant zero-config local running
const DATA_DIR = path.join(__dirname, '..', 'data');
const STORE_PATH = path.join(DATA_DIR, 'store.json');

let localStore = {
  users: {},
  recoveryIndex: {},
  pairRatings: {},
  strangerCodes: {},
  ipBans: {}
};

function loadLocalStore() {
  if (USE_SUPABASE) return;
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    if (fs.existsSync(STORE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8'));
      localStore = {
        users: parsed.users || {},
        recoveryIndex: parsed.recoveryIndex || {},
        pairRatings: parsed.pairRatings || {},
        strangerCodes: parsed.strangerCodes || {},
        ipBans: parsed.ipBans || {}
      };
    }
  } catch (err) {
    console.error('[DB] Failed to load local store, starting fresh:', err.message);
  }
}

let saveTimer = null;
function scheduleLocalSave() {
  if (USE_SUPABASE) return;
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = STORE_PATH + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(localStore, null, 2), 'utf8');
      fs.renameSync(tmp, STORE_PATH);
    } catch (err) {
      console.error('[DB] Failed to save local store:', err.message);
    }
  }, 200);
}

loadLocalStore();

async function getUserById(id) {
  if (!id) return null;
  if (USE_SUPABASE) {
    const { data, error } = await supabase.from('ts_anon_users').select('*').eq('id', id).maybeSingle();
    if (error) throw error;
    return data;
  }
  return localStore.users[id] || null;
}

async function createAnonUser() {
  const id = generateAnonId();
  const recoveryKey = generateRecoveryKey();
  const recoveryHash = sha256(`recovery:${recoveryKey}`);
  const now = new Date().toISOString();

  const record = {
    id,
    recovery_hash: recoveryHash,
    gender: 'any',
    tags: [],
    positive_count: 0,
    negative_count: 0,
    gender_report_count: 0,
    harassment_report_count: 0,
    total_chats: 0,
    banned_until: null,
    created_at: now,
    updated_at: now
  };

  if (USE_SUPABASE) {
    const { data, error } = await supabase.from('ts_anon_users').insert(record).select('*').single();
    if (error) throw error;
    return { user: data, recoveryKey };
  }

  localStore.users[id] = record;
  localStore.recoveryIndex[recoveryHash] = id;
  scheduleLocalSave();
  return { user: record, recoveryKey };
}

async function restoreByRecoveryKey(recoveryKey) {
  const cleaned = String(recoveryKey || '').trim().toUpperCase();
  if (!cleaned) return null;
  const recoveryHash = sha256(`recovery:${cleaned}`);

  if (USE_SUPABASE) {
    const { data, error } = await supabase
      .from('ts_anon_users')
      .select('*')
      .eq('recovery_hash', recoveryHash)
      .maybeSingle();
    if (error) throw error;
    return data;
  }

  const userId = localStore.recoveryIndex[recoveryHash];
  if (!userId) return null;
  return localStore.users[userId] || null;
}

async function updateUserProfile(id, { gender, tags }) {
  const validGender = ['male', 'female', 'any'].includes(gender) ? gender : 'any';
  const cleanTags = normalizeTagList(tags, 6);
  const now = new Date().toISOString();

  if (USE_SUPABASE) {
    const { data, error } = await supabase
      .from('ts_anon_users')
      .update({ gender: validGender, tags: cleanTags, updated_at: now })
      .eq('id', id)
      .select('*')
      .single();
    if (error) throw error;
    return data;
  }

  const user = localStore.users[id];
  if (!user) return null;
  user.gender = validGender;
  user.tags = cleanTags;
  user.updated_at = now;
  scheduleLocalSave();
  return user;
}

async function incrementTotalChats(userId) {
  const user = await getUserById(userId);
  if (!user) return null;
  const nextCount = (user.total_chats || 0) + 1;

  if (USE_SUPABASE) {
    const { data, error } = await supabase
      .from('ts_anon_users')
      .update({ total_chats: nextCount, updated_at: new Date().toISOString() })
      .eq('id', userId)
      .select('*')
      .single();
    if (error) throw error;
    return data;
  }

  user.total_chats = nextCount;
  user.updated_at = new Date().toISOString();
  scheduleLocalSave();
  return user;
}

async function submitRating({ raterId, targetId, vote, fakeGender = false, harassment = false }) {
  if (!raterId || !targetId || raterId === targetId) {
    return { ok: false, reason: 'Invalid rating target.' };
  }
  if (!['positive', 'negative'].includes(vote)) {
    return { ok: false, reason: 'Invalid vote.' };
  }

  const pairKey = `${raterId}:${targetId}`;
  const now = new Date().toISOString();

  // Enforce one rating per (rater -> target) pair to prevent trust-score farming
  if (USE_SUPABASE) {
    const { data: existing } = await supabase
      .from('ts_pair_ratings')
      .select('pair_key')
      .eq('pair_key', pairKey)
      .maybeSingle();

    if (existing) {
      return { ok: false, reason: 'এই ইউজারকে তুমি আগেই রেটিং দিয়েছো।' };
    }

    const { error: insertErr } = await supabase.from('ts_pair_ratings').insert({
      pair_key: pairKey,
      rater_id: raterId,
      target_id: targetId,
      vote,
      fake_gender: Boolean(fakeGender),
      harassment: Boolean(harassment),
      created_at: now
    });
    if (insertErr) throw insertErr;
  } else {
    if (localStore.pairRatings[pairKey]) {
      return { ok: false, reason: 'এই ইউজারকে তুমি আগেই রেটিং দিয়েছো।' };
    }
    localStore.pairRatings[pairKey] = {
      pair_key: pairKey,
      rater_id: raterId,
      target_id: targetId,
      vote,
      fake_gender: Boolean(fakeGender),
      harassment: Boolean(harassment),
      created_at: now
    };
  }

  const target = await getUserById(targetId);
  if (!target) return { ok: false, reason: 'User not found.' };

  const updates = {
    positive_count: (target.positive_count || 0) + (vote === 'positive' ? 1 : 0),
    negative_count: (target.negative_count || 0) + (vote === 'negative' ? 1 : 0),
    gender_report_count: (target.gender_report_count || 0) + (fakeGender ? 1 : 0),
    harassment_report_count: (target.harassment_report_count || 0) + (harassment ? 1 : 0),
    updated_at: now
  };

  let autoBanned = false;
  if (updates.harassment_report_count >= AUTO_BAN_REPORT_THRESHOLD) {
    // 24-hour automatic cooldown ban
    updates.banned_until = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    autoBanned = true;
  }

  if (USE_SUPABASE) {
    const { data: updated, error } = await supabase
      .from('ts_anon_users')
      .update(updates)
      .eq('id', targetId)
      .select('*')
      .single();
    if (error) throw error;
    return { ok: true, target: updated, autoBanned };
  }

  Object.assign(target, updates);
  scheduleLocalSave();
  return { ok: true, target, autoBanned };
}

async function createOrGetStrangerCode(userA, userB, labelA = '', labelB = '') {
  const [first, second] = userA < userB ? [userA, userB] : [userB, userA];
  const [firstLabel, secondLabel] = userA < userB ? [labelA, labelB] : [labelB, labelA];

  if (USE_SUPABASE) {
    const { data: existing } = await supabase
      .from('ts_stranger_codes')
      .select('*')
      .eq('user_a', first)
      .eq('user_b', second)
      .maybeSingle();
    if (existing) return existing;

    const code = generateStrangerCode();
    const record = {
      code,
      user_a: first,
      user_b: second,
      label_a: firstLabel,
      label_b: secondLabel,
      created_at: new Date().toISOString(),
      last_used_at: new Date().toISOString()
    };
    const { data, error } = await supabase.from('ts_stranger_codes').insert(record).select('*').single();
    if (error) throw error;
    return data;
  }

  for (const item of Object.values(localStore.strangerCodes)) {
    if (item.user_a === first && item.user_b === second) {
      return item;
    }
  }

  const code = generateStrangerCode();
  const record = {
    code,
    user_a: first,
    user_b: second,
    label_a: firstLabel,
    label_b: secondLabel,
    created_at: new Date().toISOString(),
    last_used_at: new Date().toISOString()
  };
  localStore.strangerCodes[code] = record;
  scheduleLocalSave();
  return record;
}

async function getStrangerCode(code) {
  const cleaned = String(code || '').trim().toUpperCase();
  if (!cleaned) return null;
  if (USE_SUPABASE) {
    const { data, error } = await supabase
      .from('ts_stranger_codes')
      .select('*')
      .eq('code', cleaned)
      .maybeSingle();
    if (error) throw error;
    return data;
  }
  return localStore.strangerCodes[cleaned] || null;
}

async function getUserStrangerCodes(userId) {
  if (USE_SUPABASE) {
    const { data, error } = await supabase
      .from('ts_stranger_codes')
      .select('*')
      .or(`user_a.eq.${userId},user_b.eq.${userId}`)
      .order('last_used_at', { ascending: false });
    if (error) throw error;
    return data || [];
  }

  return Object.values(localStore.strangerCodes)
    .filter((c) => c.user_a === userId || c.user_b === userId)
    .sort((a, b) => new Date(b.last_used_at) - new Date(a.last_used_at));
}

async function burnStrangerCode(code, requesterId) {
  const existing = await getStrangerCode(code);
  if (!existing) return { ok: false, reason: 'কোড পাওয়া যায়নি।' };
  if (existing.user_a !== requesterId && existing.user_b !== requesterId) {
    return { ok: false, reason: 'অনুমতি নেই।' };
  }

  if (USE_SUPABASE) {
    const { error } = await supabase.from('ts_stranger_codes').delete().eq('code', existing.code);
    if (error) throw error;
    return { ok: true, code: existing.code };
  }

  delete localStore.strangerCodes[existing.code];
  scheduleLocalSave();
  return { ok: true, code: existing.code };
}

async function checkIpBan(ipHash) {
  const now = Date.now();
  if (USE_SUPABASE) {
    const { data } = await supabase.from('ts_ip_bans').select('*').eq('ip_hash', ipHash).maybeSingle();
    if (data && new Date(data.banned_until).getTime() > now) {
      return data;
    }
    return null;
  }
  const ban = localStore.ipBans[ipHash];
  if (ban && new Date(ban.banned_until).getTime() > now) {
    return ban;
  }
  return null;
}

async function banIpHash(ipHash, hours = 24, reason = 'harassment_reports') {
  const bannedUntil = new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
  const record = { ip_hash: ipHash, reason, banned_until: bannedUntil, created_at: new Date().toISOString() };

  if (USE_SUPABASE) {
    await supabase.from('ts_ip_bans').upsert(record);
    return record;
  }
  localStore.ipBans[ipHash] = record;
  scheduleLocalSave();
  return record;
}

let lastDbPingAt = 0;
async function pingDatabase(force = false) {
  if (!USE_SUPABASE) return { ok: true, mode: 'local_json' };
  const now = Date.now();
  // Throttle DB keep-alive ping to at most once every 6 hours so Supabase stays active with minimal queries
  if (!force && now - lastDbPingAt < 6 * 60 * 60 * 1000) {
    return { ok: true, mode: 'supabase', cached: true };
  }
  const { error } = await supabase.from('ts_anon_users').select('id', { count: 'exact', head: true });
  if (error) return { ok: false, mode: 'supabase', error: error.message };
  lastDbPingAt = now;
  return { ok: true, mode: 'supabase', pingedAt: new Date(now).toISOString() };
}

module.exports = {
  USE_SUPABASE,
  pingDatabase,
  getUserById,
  createAnonUser,
  restoreByRecoveryKey,
  updateUserProfile,
  incrementTotalChats,
  submitRating,
  createOrGetStrangerCode,
  getStrangerCode,
  getUserStrangerCodes,
  burnStrangerCode,
  checkIpBan,
  banIpHash
};
