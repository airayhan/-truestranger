(() => {
  const TAG_CATEGORIES = [
    {
      id: 'university',
      label: '🎓 ইউনিভার্সিটি',
      tags: ['RU', 'RUET', 'RMC', 'DU', 'BUET', 'JU', 'CU', 'SUST', 'NSU', 'BRACU', 'NU']
    },
    {
      id: 'admission',
      label: '📚 কলেজ ও এডমিশন',
      tags: [
        'Admission', 'HSC', 'College', 'Varsity Aspirant',
        'Medical Aspirant', 'Engineering Aspirant', 'Rajshahi College', 'Dhaka College'
      ]
    },
    {
      id: 'profession',
      label: '💼 পেশা ও স্কিল',
      tags: ['Developer', 'Marketing', 'Designer', 'Freelancer', 'Business', 'BCS / Job', 'Medical', 'Student']
    },
    {
      id: 'city',
      label: '📍 শহর',
      tags: ['Rajshahi', 'Dhaka', 'Chattogram', 'Sylhet', 'Khulna', 'Rangpur', 'Barishal']
    }
  ];

  const activeCategory = {
    myTagPresets: 'university',
    targetTagPresets: 'university'
  };

  const STORAGE_KEYS = {
    userId: 'ts_anon_user_id',
    recoveryKey: 'ts_recovery_key',
    myGender: 'ts_my_gender',
    myTags: 'ts_my_tags',
    targetGender: 'ts_target_gender',
    targetTags: 'ts_target_tags',
    theme: 'ts_theme',
    agreed: 'ts_agreed',
    quickEmoji: 'ts_quick_emoji'
  };

  const EMOJI_PALETTE = ['❤️', '👋', '😊', '✨', '☕', '🌸', '🥰', '😂', '🔥', '🌙', '🎵', '🥺', '😌', '🫶', '💫', '🌹'];
  const THEME_COLORS = {
    rose: '#110b14',
    sunset: '#140e0d',
    midnight: '#0c0e18',
    blush: '#fcf6f9'
  };

  const state = {
    userId: localStorage.getItem(STORAGE_KEYS.userId) || null,
    recoveryKey: localStorage.getItem(STORAGE_KEYS.recoveryKey) || null,
    myGender: localStorage.getItem(STORAGE_KEYS.myGender) || 'any',
    myTags: JSON.parse(localStorage.getItem(STORAGE_KEYS.myTags) || '[]'),
    targetGender: localStorage.getItem(STORAGE_KEYS.targetGender) || 'any',
    targetTags: JSON.parse(localStorage.getItem(STORAGE_KEYS.targetTags) || '[]'),
    savedCodes: [],
    trust: null,
    currentMatchId: null,
    previewInterval: null,
    widenTimer: null,
    typingTimer: null,
    isTyping: false,
    mySaveVote: false,
    partnerWantsSave: false,
    codeUnlocked: false,
    feedbackPartnerId: null,
    selectedVote: null,
    onlineCount: 0,
    quickEmoji: localStorage.getItem(STORAGE_KEYS.quickEmoji) || '❤️',
    emojiSetMode: false,
    lastMsgSender: null
  };

  const $ = (id) => document.getElementById(id);
  const socket = io({ transports: ['websocket', 'polling'] });

  // Register PWA Service Worker for instant repeat opens
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    });
  }

  // --- Multi-Theme System (Velvet Rose, Golden Hour, Midnight Velvet, Soft Blush) ---
  function normalizeTheme(t) {
    if (t === 'dark') return 'rose';
    if (t === 'light') return 'blush';
    return THEME_COLORS[t] ? t : 'rose';
  }

  function applyTheme(rawTheme) {
    const theme = normalizeTheme(rawTheme);
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem(STORAGE_KEYS.theme, theme);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', THEME_COLORS[theme]);
    document.querySelectorAll('.theme-option').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.themeChoice === theme);
    });
  }
  applyTheme(localStorage.getItem(STORAGE_KEYS.theme) || 'rose');

  const themePopover = $('themePopover');
  $('themeBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    themePopover.classList.toggle('hidden');
  });
  document.querySelectorAll('.theme-option').forEach((btn) => {
    btn.addEventListener('click', () => {
      applyTheme(btn.dataset.themeChoice);
      themePopover.classList.add('hidden');
    });
  });
  document.addEventListener('click', (e) => {
    if (!themePopover.classList.contains('hidden') && !e.target.closest('.theme-menu-wrap')) {
      themePopover.classList.add('hidden');
    }
  });

  // --- Setup Card Tabs (Me / Target) ---
  document.querySelectorAll('.setup-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      const target = tab.dataset.setupTab;
      document.querySelectorAll('.setup-tab').forEach((t) => {
        const active = t.dataset.setupTab === target;
        t.classList.toggle('active', active);
        t.setAttribute('aria-selected', String(active));
      });
      $('setupPanelMe').classList.toggle('hidden', target !== 'me');
      $('setupPanelTarget').classList.toggle('hidden', target !== 'target');
    });
  });

  function updateTagTabBadges() {
    const myB = $('myTagCountBadge');
    const tgB = $('targetTagCountBadge');
    if (myB) {
      myB.textContent = state.myTags.length;
      myB.classList.toggle('hidden', state.myTags.length === 0);
    }
    if (tgB) {
      tgB.textContent = state.targetTags.length;
      tgB.classList.toggle('hidden', state.targetTags.length === 0);
    }
  }

  // --- Toast ---
  let toastTimer = null;
  function showToast(msg, duration = 3000) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), duration);
  }

  // --- View Switcher ---
  function showView(viewId) {
    ['lobbyView', 'searchingView', 'chatView'].forEach((id) => {
      $(id).classList.toggle('hidden', id !== viewId);
    });
  }

  // --- Format Trust Helpers ---
  function formatTrustPill(trust) {
    if (!trust || trust.totalVotes === 0) {
      return { text: 'New User', cls: 'new' };
    }
    if (trust.badge === 'trusted') {
      return { text: `${trust.score}% Trusted`, cls: 'trusted' };
    }
    if (trust.badge === 'neutral') {
      return { text: `${trust.score}% Positive`, cls: 'neutral' };
    }
    if (trust.badge === 'risky') {
      return { text: `${trust.score}% Low Trust`, cls: 'risky' };
    }
    return { text: `${trust.score}% (${trust.totalVotes})`, cls: 'new' };
  }

  function formatGender(g) {
    if (g === 'male') return 'Male';
    if (g === 'female') return 'Female';
    return 'Unspecified';
  }

  function renderMyTrust() {
    const badge = formatTrustPill(state.trust);
    const pillEl = $('myTrustBadge');
    pillEl.textContent = badge.text;
    pillEl.className = `trust-pill ${badge.cls}`;

    const chats = state.trust?.totalChats || 0;
    const pos = state.trust?.positiveCount || 0;
    const neg = state.trust?.negativeCount || 0;
    $('myTrustMeta').textContent = `${chats} চ্যাট • 👍 ${pos} / 👎 ${neg}`;

    $('myRecoveryKeyDisplay').textContent =
      state.recoveryKey || 'আগের সেশন থেকে রিস্টোর করা (নতুন কোড তৈরি হয়নি)';
  }

  // --- Render Categorized Presets & Selected Tags ---
  function renderTagSection(presetsElId, selectedElId, tagArray, storageKey) {
    const presetsEl = $(presetsElId);
    const selectedEl = $(selectedElId);
    presetsEl.innerHTML = '';
    selectedEl.innerHTML = '';

    const lowerSet = new Set(tagArray.map((t) => t.toLowerCase()));
    const currentCatId = activeCategory[presetsElId] || 'university';

    // Category tabs bar
    const tabsBar = document.createElement('div');
    tabsBar.className = 'cat-tabs';
    tabsBar.style.width = '100%';
    TAG_CATEGORIES.forEach((cat) => {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'cat-tab' + (cat.id === currentCatId ? ' active' : '');
      tab.textContent = cat.label;
      tab.addEventListener('click', () => {
        activeCategory[presetsElId] = cat.id;
        renderTagSection(presetsElId, selectedElId, tagArray, storageKey);
      });
      tabsBar.appendChild(tab);
    });
    presetsEl.appendChild(tabsBar);

    const activeCat = TAG_CATEGORIES.find((c) => c.id === currentCatId) || TAG_CATEGORIES[0];

    activeCat.tags.forEach((tag) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chip' + (lowerSet.has(tag.toLowerCase()) ? ' selected' : '');
      btn.textContent = tag;
      btn.addEventListener('click', () => {
        const idx = tagArray.findIndex((t) => t.toLowerCase() === tag.toLowerCase());
        if (idx !== -1) {
          tagArray.splice(idx, 1);
        } else {
          if (tagArray.length >= 6) {
            showToast('সর্বোচ্চ ৬টি কিওয়ার্ড সিলেক্ট করা যাবে।');
            return;
          }
          tagArray.push(tag);
        }
        localStorage.setItem(storageKey, JSON.stringify(tagArray));
        renderTagSection(presetsElId, selectedElId, tagArray, storageKey);
      });
      presetsEl.appendChild(btn);
    });

    tagArray.forEach((tag, idx) => {
      const pill = document.createElement('span');
      pill.className = 'tag-pill';
      pill.textContent = tag;
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.textContent = '✕';
      rm.addEventListener('click', () => {
        tagArray.splice(idx, 1);
        localStorage.setItem(storageKey, JSON.stringify(tagArray));
        renderTagSection(presetsElId, selectedElId, tagArray, storageKey);
      });
      pill.appendChild(rm);
      selectedEl.appendChild(pill);
    });
    updateTagTabBadges();
  }

  function addCustomTag(inputId, tagArray, presetsElId, selectedElId, storageKey) {
    const input = $(inputId);
    const raw = input.value.trim();
    if (!raw) return;
    const parts = raw.split(',').map((s) => s.trim()).filter(Boolean);
    for (const p of parts) {
      if (tagArray.length >= 6) {
        showToast('সর্বোচ্চ ৬টি কিওয়ার্ড যোগ করা যাবে।');
        break;
      }
      if (!tagArray.some((t) => t.toLowerCase() === p.toLowerCase())) {
        tagArray.push(p.slice(0, 28));
      }
    }
    input.value = '';
    localStorage.setItem(storageKey, JSON.stringify(tagArray));
    renderTagSection(presetsElId, selectedElId, tagArray, storageKey);
  }

  function bindSegmented(groupId, initialVal, onChange) {
    const group = $(groupId);
    const buttons = group.querySelectorAll('.seg-btn');
    buttons.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.val === initialVal);
      btn.addEventListener('click', () => {
        buttons.forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        onChange(btn.dataset.val);
      });
    });
  }

  bindSegmented('myGenderGroup', state.myGender, (val) => {
    state.myGender = val;
    localStorage.setItem(STORAGE_KEYS.myGender, val);
  });

  bindSegmented('targetGenderGroup', state.targetGender, (val) => {
    state.targetGender = val;
    localStorage.setItem(STORAGE_KEYS.targetGender, val);
  });

  renderTagSection('myTagPresets', 'mySelectedTags', state.myTags, STORAGE_KEYS.myTags);
  renderTagSection('targetTagPresets', 'targetSelectedTags', state.targetTags, STORAGE_KEYS.targetTags);

  $('addMyTagBtn').addEventListener('click', () =>
    addCustomTag('myCustomTagInput', state.myTags, 'myTagPresets', 'mySelectedTags', STORAGE_KEYS.myTags)
  );
  $('myCustomTagInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addCustomTag('myCustomTagInput', state.myTags, 'myTagPresets', 'mySelectedTags', STORAGE_KEYS.myTags);
    }
  });

  $('addTargetTagBtn').addEventListener('click', () =>
    addCustomTag('targetCustomTagInput', state.targetTags, 'targetTagPresets', 'targetSelectedTags', STORAGE_KEYS.targetTags)
  );
  $('targetCustomTagInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addCustomTag('targetCustomTagInput', state.targetTags, 'targetTagPresets', 'targetSelectedTags', STORAGE_KEYS.targetTags);
    }
  });

  // --- Rules Agreement ---
  const agreeBox = $('agreeRules');
  const startBtn = $('startMatchBtn');
  if (localStorage.getItem(STORAGE_KEYS.agreed) === '1') {
    agreeBox.checked = true;
    startBtn.disabled = false;
  }
  agreeBox.addEventListener('change', () => {
    startBtn.disabled = !agreeBox.checked;
    localStorage.setItem(STORAGE_KEYS.agreed, agreeBox.checked ? '1' : '0');
  });

  // --- Saved Codes Drawer ---
  function renderSavedCodes() {
    const badge = $('savedCountBadge');
    badge.textContent = state.savedCodes.length;
    badge.classList.toggle('hidden', state.savedCodes.length === 0);

    const list = $('savedCodesList');
    list.innerHTML = '';

    if (state.savedCodes.length === 0) {
      list.innerHTML = '<p class="modal-sub">এখনো কোনো স্ট্রেঞ্জার সেভ করা হয়নি। চ্যাট চলাকালীন দুইজনেই "Save" টিক দিলে কোড এখানে সেভ হবে।</p>';
      return;
    }

    state.savedCodes.forEach((item) => {
      const row = document.createElement('div');
      row.className = 'saved-item';

      const info = document.createElement('div');
      info.innerHTML = `<div class="saved-code">${escapeHtml(item.code)}</div><div class="saved-tags">${escapeHtml(item.partnerTags || 'Saved Stranger')}</div>`;

      const actions = document.createElement('div');
      actions.className = 'saved-actions';

      const joinBtn = document.createElement('button');
      joinBtn.className = 'small-btn';
      joinBtn.textContent = 'Chat';
      joinBtn.addEventListener('click', () => {
        $('savedModal').classList.add('hidden');
        joinByStrangerCode(item.code);
      });

      const burnBtn = document.createElement('button');
      burnBtn.className = 'small-btn';
      burnBtn.style.color = '#f87171';
      burnBtn.textContent = 'Burn';
      burnBtn.addEventListener('click', () => {
        if (!confirm(`কোড ${item.code} চিরতরে মুছে ফেলতে চাও?`)) return;
        socket.emit('code:burn', { code: item.code }, (res) => {
          if (res?.ok) {
            state.savedCodes = state.savedCodes.filter((c) => c.code !== item.code);
            renderSavedCodes();
            showToast('স্ট্রেঞ্জার কোড স্থায়ীভাবে মুছে ফেলা হয়েছে।');
          } else {
            showToast(res?.reason || 'ডিলিট করা যায়নি।');
          }
        });
      });

      actions.append(joinBtn, burnBtn);
      row.append(info, actions);
      list.appendChild(row);
    });
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // --- Modals ---
  $('savedBtn').addEventListener('click', () => {
    renderSavedCodes();
    $('savedModal').classList.remove('hidden');
  });
  $('profileBtn').addEventListener('click', () => $('profileModal').classList.remove('hidden'));
  $('openRecoveryQuick').addEventListener('click', () => $('profileModal').classList.remove('hidden'));

  document.querySelectorAll('.close-x').forEach((btn) => {
    btn.addEventListener('click', () => {
      $(btn.dataset.close).classList.add('hidden');
    });
  });

  ['savedModal', 'profileModal'].forEach((id) => {
    $(id).addEventListener('click', (e) => {
      if (e.target === $(id)) $(id).classList.add('hidden');
    });
  });

  $('copyRecoveryBtn').addEventListener('click', async () => {
    if (!state.recoveryKey) {
      showToast('রিকাভারি কোড কপি করার জন্য পাওয়া যায়নি।');
      return;
    }
    try {
      await navigator.clipboard.writeText(state.recoveryKey);
      showToast('Recovery Key কপি করা হয়েছে! নিরাপদে সেভ করে রাখো।');
    } catch {
      showToast('কপি করা যায়নি, ম্যানুয়ালি সিলেক্ট করে কপি করো।');
    }
  });

  $('restoreKeyBtn').addEventListener('click', () => {
    const key = $('restoreKeyInput').value.trim().toUpperCase();
    if (!key) return;
    socket.emit('auth:restore', { recoveryKey: key }, (res) => {
      if (!res?.ok) {
        showToast(res?.reason || 'রিস্টোর ব্যর্থ হয়েছে।');
        return;
      }
      state.userId = res.userId;
      state.recoveryKey = key;
      state.trust = res.trust;
      state.savedCodes = res.savedCodes || [];
      localStorage.setItem(STORAGE_KEYS.userId, res.userId);
      localStorage.setItem(STORAGE_KEYS.recoveryKey, key);
      renderMyTrust();
      renderSavedCodes();
      $('restoreKeyInput').value = '';
      $('profileModal').classList.add('hidden');
      showToast('অ্যাকাউন্ট ও ট্রাস্ট স্কোর সফলভাবে রিস্টোর হয়েছে!');
    });
  });

  // --- Auth Init on Connect ---
  socket.on('connect', () => {
    socket.emit('auth:init', { userId: state.userId }, (res) => {
      if (!res?.ok) return;
      state.userId = res.userId;
      localStorage.setItem(STORAGE_KEYS.userId, res.userId);
      if (res.newRecoveryKey) {
        state.recoveryKey = res.newRecoveryKey;
        localStorage.setItem(STORAGE_KEYS.recoveryKey, res.newRecoveryKey);
      }
      state.trust = res.trust;
      state.savedCodes = res.savedCodes || [];
      renderMyTrust();
      renderSavedCodes();
    });
  });

  socket.on('online:count', (count) => {
    state.onlineCount = Number(count) || 0;
    $('onlineCount').textContent = state.onlineCount;
    updateQuietQueueTip();
  });

  function updateQuietQueueTip() {
    const isSearching = !$('searchingView').classList.contains('hidden');
    const isQuiet = isSearching && state.onlineCount <= 1;
    $('searchingQuietTip').classList.toggle('hidden', !isQuiet);
    $('shareInviteBtn').classList.toggle('hidden', !isQuiet);
  }

  $('shareInviteBtn').addEventListener('click', async () => {
    const shareUrl = window.location.origin;
    const shareText = 'TrueStranger-এ অ্যানোনিমাস চ্যাট করো (বাংলাদেশের ক্যাম্পাস ও কিওয়ার্ড ম্যাচিং): ' + shareUrl;
    try {
      if (navigator.share) {
        await navigator.share({ title: 'TrueStranger', text: shareText, url: shareUrl });
      } else {
        await navigator.clipboard.writeText(shareUrl);
        showToast('লিংক কপি হয়েছে! বন্ধু বা গ্রুপে শেয়ার করো।');
      }
    } catch {
      showToast('লিংক কপি করা যায়নি।');
    }
  });

  // --- Start Matching ---
  startBtn.addEventListener('click', () => {
    startMatching();
  });

  function startMatching() {
    socket.emit(
      'match:start',
      {
        myGender: state.myGender,
        myTags: state.myTags,
        targetGender: state.targetGender,
        targetTags: state.targetTags
      },
      (res) => {
        if (!res?.ok) {
          showToast(res?.reason || 'ম্যাচিং শুরু করা যায়নি।');
          return;
        }
        showView('searchingView');
        $('searchingTitle').textContent = 'TrueStranger খোঁজা হচ্ছে...';
        const filterDesc = state.targetTags.length
          ? `টার্গেট কিওয়ার্ড: ${state.targetTags.join(', ')}`
          : 'পুরো বাংলাদেশ থেকে ম্যাচ খোঁজা হচ্ছে';
        $('searchingSubtitle').textContent = filterDesc;
        $('widenSearchBtn').classList.add('hidden');
        updateQuietQueueTip();

        clearTimeout(state.widenTimer);
        if (state.targetTags.length > 0 || state.targetGender !== 'any') {
          state.widenTimer = setTimeout(() => {
            $('widenSearchBtn').classList.remove('hidden');
          }, 12000);
        }
      }
    );
  }

  $('widenSearchBtn').addEventListener('click', () => {
    socket.emit('match:widen', {}, (res) => {
      if (res?.ok) {
        $('widenSearchBtn').classList.add('hidden');
        $('searchingSubtitle').textContent = 'এখন পুরো বাংলাদেশ থেকে সবাইকে খোঁজা হচ্ছে...';
      }
    });
  });

  $('cancelSearchBtn').addEventListener('click', () => {
    clearTimeout(state.widenTimer);
    socket.emit('match:cancel');
    showView('lobbyView');
  });

  // --- Quick Code Reconnect ---
  function joinByStrangerCode(codeRaw) {
    const code = String(codeRaw || '').trim().toUpperCase();
    if (!code) {
      showToast('স্ট্রেঞ্জার কোড লিখো।');
      return;
    }
    socket.emit('code:join', { code }, (res) => {
      if (!res?.ok) {
        showToast(res?.reason || 'কোড দিয়ে কানেক্ট করা যায়নি।');
        return;
      }
      if (res.status === 'waiting') {
        showView('searchingView');
        $('searchingTitle').textContent = `প্রাইভেট রুম (${code})`;
        $('searchingSubtitle').textContent = 'তোমার সেভ করা স্ট্রেঞ্জারের অনলাইনে আসার অপেক্ষায়...';
        $('widenSearchBtn').classList.add('hidden');
      }
    });
  }

  $('quickCodeJoinBtn').addEventListener('click', () => {
    joinByStrangerCode($('quickCodeInput').value);
  });

  // --- Pre-Chat Preview Popup ---
  socket.on('match:preview', ({ matchId, timeoutMs, matchedTags, partner }) => {
    clearTimeout(state.widenTimer);
    state.currentMatchId = matchId;

    const trustInfo = formatTrustPill(partner.trust);
    $('previewScore').textContent = trustInfo.text;
    $('previewStats').textContent = `${partner.trust.totalChats} চ্যাট • 👍 ${partner.trust.positiveCount} / 👎 ${partner.trust.negativeCount}`;
    $('previewGender').textContent = formatGender(partner.gender);
    $('previewGenderWarnRow').classList.toggle('hidden', !partner.trust.genderWarning);

    const matchedEl = $('previewMatchedTags');
    matchedEl.innerHTML = matchedTags.length
      ? matchedTags.map((t) => `<span class="mini-tag matched">${escapeHtml(t)}</span>`).join('')
      : '<span class="mini-tag">Bangladesh</span>';

    const allEl = $('previewAllTags');
    allEl.innerHTML = (partner.tags || []).length
      ? partner.tags.map((t) => `<span class="mini-tag">${escapeHtml(t)}</span>`).join('')
      : '<span class="mini-tag">কোনো ট্যাগ দেওয়া হয়নি</span>';

    $('previewWaitNote').classList.add('hidden');
    $('acceptPreviewBtn').disabled = false;
    $('previewModal').classList.remove('hidden');

    const fill = $('previewCountdownFill');
    fill.style.width = '100%';
    const start = Date.now();
    clearInterval(state.previewInterval);
    state.previewInterval = setInterval(() => {
      const elapsed = Date.now() - start;
      const pct = Math.max(0, 100 - (elapsed / timeoutMs) * 100);
      fill.style.width = `${pct}%`;
      if (pct <= 0) clearInterval(state.previewInterval);
    }, 100);
  });

  $('acceptPreviewBtn').addEventListener('click', () => {
    if (!state.currentMatchId) return;
    $('acceptPreviewBtn').disabled = true;
    $('previewWaitNote').classList.remove('hidden');
    socket.emit('match:decision', { matchId: state.currentMatchId, accept: true });
  });

  $('skipPreviewBtn').addEventListener('click', () => {
    if (!state.currentMatchId) return;
    socket.emit('match:decision', { matchId: state.currentMatchId, accept: false });
  });

  socket.on('match:partner_accepted', () => {
    if (!$('acceptPreviewBtn').disabled) {
      showToast('অপরজন Accept করেছে! তুমি চাইলে Accept করো।', 2000);
    }
  });

  socket.on('match:preview_cancelled', ({ reason, bySelf }) => {
    clearInterval(state.previewInterval);
    state.currentMatchId = null;
    $('previewModal').classList.add('hidden');
    showView('lobbyView');
    if (reason === 'timeout') {
      showToast('সময় শেষ হয়ে যাওয়ায় ম্যাচ বাতিল হয়েছে।');
    } else if (!bySelf) {
      showToast('অপরজন ম্যাচটি স্কিপ করেছে। আবার চেষ্টা করো!');
    }
  });

  // --- Live Ephemeral Chat ---
  socket.on('chat:started', ({ isCodeRoom, code, matchedTags, partner }) => {
    clearInterval(state.previewInterval);
    clearTimeout(state.widenTimer);
    state.currentMatchId = null;
    state.mySaveVote = false;
    state.partnerWantsSave = false;
    state.codeUnlocked = false;

    $('previewModal').classList.add('hidden');
    showView('chatView');

    $('chatPartnerName').textContent = isCodeRoom ? `Saved Stranger (${code})` : 'TrueStranger';
    const badge = formatTrustPill(partner.trust);
    const trustEl = $('chatPartnerTrust');
    trustEl.textContent = badge.text;
    trustEl.className = `trust-pill small ${badge.cls}`;
    $('chatPartnerGenderWarn').classList.toggle('hidden', !partner.trust.genderWarning);

    const tagsEl = $('chatPartnerTags');
    const tagList = [...new Set([...(matchedTags || []), ...(partner.tags || [])])].slice(0, 5);
    tagsEl.innerHTML = tagList
      .map((t) => {
        const isMatched = (matchedTags || []).includes(t);
        return `<span class="mini-tag ${isMatched ? 'matched' : ''}">${escapeHtml(t)}</span>`;
      })
      .join('');

    const saveBtn = $('saveStrangerBtn');
    saveBtn.classList.toggle('hidden', isCodeRoom);
    saveBtn.classList.remove('active');
    $('reportChatBtn').classList.toggle('hidden', isCodeRoom);
    $('saveBanner').classList.add('hidden');

    state.lastMsgSender = null;
    $('messagesList').innerHTML = '';
    $('typingIndicator').classList.add('hidden');
    $('emojiTray').classList.add('hidden');
    $('emojiToggleBtn').classList.remove('active');
    $('icebreakerBar').classList.remove('hidden');
    $('chatInput').value = '';
    syncComposerButtons();

    appendSystemMsg(
      isCodeRoom
        ? `প্রাইভেট রুম (${code}) কানেক্ট হয়েছে! কথা বলো।`
        : 'কানেক্ট হয়েছো! ভদ্রভাবে কথা বলো। ভালো লাগলে দুজনে "Save" টিক দিয়ে স্ট্রেঞ্জার কোড আনলক করতে পারো।'
    );
    $('chatInput').focus();
  });

  function isEmojiOnly(text) {
    const trimmed = String(text || '').trim();
    if (!trimmed || trimmed.length > 14) return false;
    try {
      const stripped = trimmed.replace(/\s+/g, '');
      return /^(?:\p{Extended_Pictographic}|\u200D|\uFE0F){1,3}$/u.test(stripped);
    } catch {
      return false;
    }
  }

  function formatNowTime() {
    try {
      return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  }

  function appendSystemMsg(text) {
    state.lastMsgSender = 'system';
    const el = document.createElement('div');
    el.className = 'msg-system';
    el.textContent = text;
    $('messagesList').appendChild(el);
    $('messagesList').scrollTop = $('messagesList').scrollHeight;
  }

  function appendChatMsg(text, who) {
    $('icebreakerBar').classList.add('hidden');
    const isGrouped = state.lastMsgSender === who;
    state.lastMsgSender = who;

    const row = document.createElement('div');
    row.className = `msg-row ${who} ${isGrouped ? 'grouped' : 'new-group'}`;

    const bubble = document.createElement('div');
    bubble.className = 'msg-bubble' + (isEmojiOnly(text) ? ' emoji-only' : '');
    bubble.textContent = text;

    const time = document.createElement('span');
    time.className = 'msg-time';
    time.textContent = formatNowTime();

    row.append(bubble, time);
    $('messagesList').appendChild(row);
    $('messagesList').scrollTop = $('messagesList').scrollHeight;
  }

  function syncComposerButtons() {
    const hasText = $('chatInput').value.trim().length > 0;
    $('sendMsgBtn').classList.toggle('hidden', !hasText);
    $('quickEmojiBtn').classList.toggle('hidden', hasText);
    $('quickEmojiBtn').textContent = state.quickEmoji;
  }

  function sendChatMessage(rawText) {
    const text = String(rawText || '').trim();
    if (!text) return;
    socket.emit('chat:message', { text }, (res) => {
      if (!res?.ok) {
        showToast(res?.reason || 'মেসেজ পাঠানো যায়নি।');
        return;
      }
      appendChatMsg(res.text, 'me');
      $('chatInput').value = '';
      syncComposerButtons();
      if (state.isTyping) {
        state.isTyping = false;
        socket.emit('chat:typing', { typing: false });
      }
    });
  }

  // --- Quick Emoji Tray & Icebreakers ---
  function renderEmojiGrid() {
    const grid = $('emojiGrid');
    grid.innerHTML = '';
    EMOJI_PALETTE.forEach((em) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'emoji-cell' + (em === state.quickEmoji ? ' is-quick' : '');
      btn.textContent = em;
      btn.addEventListener('click', () => {
        if (state.emojiSetMode) {
          state.quickEmoji = em;
          localStorage.setItem(STORAGE_KEYS.quickEmoji, em);
          state.emojiSetMode = false;
          $('emojiSetModeBtn').classList.remove('active');
          $('emojiSetModeBtn').textContent = 'কুইক-ইমোজি বদলাও';
          syncComposerButtons();
          renderEmojiGrid();
          showToast(`কুইক-ইমোজি ${em} সেট করা হয়েছে!`);
          return;
        }
        const input = $('chatInput');
        if (input.value.trim().length === 0) {
          sendChatMessage(em);
          $('emojiTray').classList.add('hidden');
          $('emojiToggleBtn').classList.remove('active');
        } else {
          input.value += em;
          input.focus();
          syncComposerButtons();
        }
      });
      grid.appendChild(btn);
    });
  }
  renderEmojiGrid();
  syncComposerButtons();

  $('emojiToggleBtn').addEventListener('click', () => {
    const isHidden = $('emojiTray').classList.toggle('hidden');
    $('emojiToggleBtn').classList.toggle('active', !isHidden);
  });

  $('emojiSetModeBtn').addEventListener('click', () => {
    state.emojiSetMode = !state.emojiSetMode;
    $('emojiSetModeBtn').classList.toggle('active', state.emojiSetMode);
    $('emojiSetModeBtn').textContent = state.emojiSetMode ? 'যেকোনো ইমোজি ট্যাপ করো' : 'কুইক-ইমোজি বদলাও';
  });

  $('quickEmojiBtn').addEventListener('click', () => {
    sendChatMessage(state.quickEmoji);
  });

  document.querySelectorAll('.ice-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      sendChatMessage(chip.dataset.ice);
    });
  });

  $('chatForm').addEventListener('submit', (e) => {
    e.preventDefault();
    sendChatMessage($('chatInput').value);
  });

  $('chatInput').addEventListener('input', () => {
    syncComposerButtons();
    if (!state.isTyping) {
      state.isTyping = true;
      socket.emit('chat:typing', { typing: true });
    }
    clearTimeout(state.typingTimer);
    state.typingTimer = setTimeout(() => {
      state.isTyping = false;
      socket.emit('chat:typing', { typing: false });
    }, 1500);
  });

  socket.on('chat:message', ({ text }) => {
    $('typingIndicator').classList.add('hidden');
    appendChatMsg(text, 'stranger');
  });

  socket.on('chat:typing', ({ typing }) => {
    $('typingIndicator').classList.toggle('hidden', !typing);
  });

  // --- Mutual Save Stranger ---
  $('saveStrangerBtn').addEventListener('click', () => {
    if (state.codeUnlocked) return;
    state.mySaveVote = !state.mySaveVote;
    $('saveStrangerBtn').classList.toggle('active', state.mySaveVote);
    socket.emit('chat:toggle_save', { save: state.mySaveVote });
    updateSaveBanner();
  });

  socket.on('chat:partner_save_state', ({ wantsSave }) => {
    state.partnerWantsSave = wantsSave;
    updateSaveBanner();
  });

  function updateSaveBanner() {
    const banner = $('saveBanner');
    if (state.codeUnlocked) return;
    if (state.partnerWantsSave && !state.mySaveVote) {
      banner.textContent = '✨ অপরজন তোমাকে সেভ করতে চায়! "Save" টিক দিলে স্ট্রেঞ্জার কোড আনলক হবে।';
      banner.classList.remove('hidden');
    } else if (state.mySaveVote && !state.partnerWantsSave) {
      banner.textContent = '☑ তুমি Save টিক দিয়েছো — অপরজন টিক দিলেই স্ট্রেঞ্জার কোড তৈরি হবে।';
      banner.classList.remove('hidden');
    } else {
      banner.classList.add('hidden');
    }
  }

  socket.on('chat:code_unlocked', ({ code, partnerTags }) => {
    state.codeUnlocked = true;
    const banner = $('saveBanner');
    banner.textContent = `🎉 স্ট্রেঞ্জার কোড আনলক হয়েছে: ${code} (তোমার Saved লিস্টে যোগ হয়েছে!)`;
    banner.classList.remove('hidden');

    if (!state.savedCodes.some((c) => c.code === code)) {
      state.savedCodes.unshift({ code, partnerTags, createdAt: new Date().toISOString() });
      renderSavedCodes();
    }
    appendSystemMsg(`🔗 মিউচুয়াল স্ট্রেঞ্জার কোড আনলক হয়েছে: ${code}`);
    showToast(`স্ট্রেঞ্জার কোড ${code} সেভ হয়েছে!`, 4000);
  });

  $('endChatBtn').addEventListener('click', () => {
    socket.emit('chat:end');
  });

  $('reportChatBtn').addEventListener('click', () => {
    socket.emit('chat:report');
  });

  socket.on('chat:ended', ({ bySelf, canRate, quickReport, partnerId }) => {
    showView('lobbyView');
    if (quickReport) {
      showToast('চ্যাট বন্ধ করা হয়েছে। এখন রিপোর্ট সাবমিট করো।');
    } else {
      showToast(bySelf ? 'চ্যাট শেষ করেছো। সব মেসেজ মুছে গেছে।' : 'অপরজন চ্যাট শেষ করেছে। সব মেসেজ মুছে গেছে।');
    }

    if (canRate && partnerId) {
      openFeedbackModal(partnerId, Boolean(quickReport));
    }
  });

  // --- Post-Chat Binance-Style Feedback ---
  function openFeedbackModal(partnerId, presetHarassment = false) {
    state.feedbackPartnerId = partnerId;
    state.selectedVote = presetHarassment ? 'negative' : null;
    $('votePositiveBtn').classList.remove('selected');
    $('voteNegativeBtn').classList.toggle('selected', presetHarassment);
    $('reportFakeGender').checked = false;
    $('reportHarassment').checked = presetHarassment;
    $('submitFeedbackBtn').disabled = !presetHarassment;
    $('feedbackModal').classList.remove('hidden');
  }

  $('votePositiveBtn').addEventListener('click', () => {
    state.selectedVote = 'positive';
    $('votePositiveBtn').classList.add('selected');
    $('voteNegativeBtn').classList.remove('selected');
    $('submitFeedbackBtn').disabled = false;
  });

  $('voteNegativeBtn').addEventListener('click', () => {
    state.selectedVote = 'negative';
    $('voteNegativeBtn').classList.add('selected');
    $('votePositiveBtn').classList.remove('selected');
    $('submitFeedbackBtn').disabled = false;
  });

  $('skipFeedbackBtn').addEventListener('click', () => {
    $('feedbackModal').classList.add('hidden');
  });

  $('submitFeedbackBtn').addEventListener('click', () => {
    if (!state.feedbackPartnerId || !state.selectedVote) return;
    socket.emit(
      'rating:submit',
      {
        partnerId: state.feedbackPartnerId,
        vote: state.selectedVote,
        fakeGender: $('reportFakeGender').checked,
        harassment: $('reportHarassment').checked
      },
      (res) => {
        $('feedbackModal').classList.add('hidden');
        if (res?.ok) {
          showToast('ধন্যবাদ! তোমার ট্রাস্ট ফিডব্যাক যোগ হয়েছে।');
        } else {
          showToast(res?.reason || 'ফিডব্যাক দেওয়া যায়নি।');
        }
      }
    );
  });
})();
