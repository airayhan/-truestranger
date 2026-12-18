const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const { io } = require('socket.io-client');

const PORT = 3099;
const URL = `http://localhost:${PORT}`;

function emitAck(socket, event, payload = {}) {
  return new Promise((resolve) => socket.emit(event, payload, resolve));
}

function waitForEvent(socket, event, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout waiting for ${event}`)), timeoutMs);
    socket.once(event, (data) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

async function waitForHealth() {
  for (let i = 0; i < 30; i++) {
    try {
      const res = await fetch(`${URL}/health`);
      if (res.ok) return await res.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('Server did not start in time');
}

async function run() {
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], {
    env: { ...process.env, PORT: String(PORT) },
    stdio: 'pipe'
  });

  let clientA, clientB, clientC;
  try {
    const health = await waitForHealth();
    assert.strictEqual(health.ok, true);
    console.log('1. /health OK:', health.service);

    clientA = io(URL);
    clientB = io(URL);
    await Promise.all([waitForEvent(clientA, 'connect'), waitForEvent(clientB, 'connect')]);

    // 2. Auth init
    const authA = await emitAck(clientA, 'auth:init', {});
    const authB = await emitAck(clientB, 'auth:init', {});
    assert.strictEqual(authA.ok, true);
    assert.strictEqual(authB.ok, true);
    assert.ok(authA.newRecoveryKey.startsWith('TS-'));
    console.log('2. Anonymous profiles & recovery keys OK');

    // 3. Keyword + Gender matching -> Pre-chat Preview Popup
    const previewAPromise = waitForEvent(clientA, 'match:preview');
    const previewBPromise = waitForEvent(clientB, 'match:preview');

    await emitAck(clientA, 'match:start', {
      myGender: 'male',
      myTags: ['RU', 'Developer'],
      targetGender: 'any',
      targetTags: ['RU']
    });
    await emitAck(clientB, 'match:start', {
      myGender: 'female',
      myTags: ['RU', 'Marketing'],
      targetGender: 'male',
      targetTags: ['Developer']
    });

    const [prevA, prevB] = await Promise.all([previewAPromise, previewBPromise]);
    assert.strictEqual(prevA.matchId, prevB.matchId);
    assert.ok(prevA.matchedTags.includes('RU'));
    assert.strictEqual(prevA.partner.gender, 'female');
    console.log('3. Keyword/Gender match & Pre-Chat Preview Popup OK');

    // 4. Both accept preview -> Ephemeral Chat Starts
    const startAPromise = waitForEvent(clientA, 'chat:started');
    const startBPromise = waitForEvent(clientB, 'chat:started');
    clientA.emit('match:decision', { matchId: prevA.matchId, accept: true });
    clientB.emit('match:decision', { matchId: prevB.matchId, accept: true });
    await Promise.all([startAPromise, startBPromise]);
    console.log('4. Both accepted -> Ephemeral Chat Started OK');

    // 5. Messaging + Safety Filters (Link & BD Phone blocked)
    const linkRes = await emitAck(clientA, 'chat:message', { text: 'visit https://evil.com' });
    assert.strictEqual(linkRes.ok, false);
    const phoneRes = await emitAck(clientA, 'chat:message', { text: 'call 01712345678' });
    assert.strictEqual(phoneRes.ok, false);

    // Exchange 4 clean messages to unlock Binance-style rating
    for (let i = 1; i <= 2; i++) {
      const msgB = waitForEvent(clientB, 'chat:message');
      const r1 = await emitAck(clientA, 'chat:message', { text: `Assalamu Alaikum ${i}` });
      assert.strictEqual(r1.ok, true);
      await msgB;

      const msgA = waitForEvent(clientA, 'chat:message');
      const r2 = await emitAck(clientB, 'chat:message', { text: `Walaikum Assalam ${i}` });
      assert.strictEqual(r2.ok, true);
      await msgA;
    }
    console.log('5. Messaging + Link/Phone safety filters OK');

    // 6. Mutual Save Stranger -> Unlocks Stranger Code
    const codeAPromise = waitForEvent(clientA, 'chat:code_unlocked');
    const codeBPromise = waitForEvent(clientB, 'chat:code_unlocked');
    await emitAck(clientA, 'chat:toggle_save', { save: true });
    await emitAck(clientB, 'chat:toggle_save', { save: true });
    const [codeA, codeB] = await Promise.all([codeAPromise, codeBPromise]);
    assert.strictEqual(codeA.code, codeB.code);
    assert.ok(codeA.code.startsWith('STR-'));
    console.log('6. Mutual Save -> Stranger Code unlocked:', codeA.code);

    // 7. End Chat -> Binance-Style Rating unlocked
    const endAPromise = waitForEvent(clientA, 'chat:ended');
    const endBPromise = waitForEvent(clientB, 'chat:ended');
    clientA.emit('chat:end');
    const [endA, endB] = await Promise.all([endAPromise, endBPromise]);
    assert.strictEqual(endA.canRate, true);
    assert.strictEqual(endB.canRate, true);

    const rateRes = await emitAck(clientA, 'rating:submit', {
      partnerId: endA.partnerId,
      vote: 'positive',
      fakeGender: false,
      harassment: false
    });
    assert.strictEqual(rateRes.ok, true);

    // Duplicate rating should be blocked
    const dupRes = await emitAck(clientA, 'rating:submit', {
      partnerId: endA.partnerId,
      vote: 'positive'
    });
    assert.strictEqual(dupRes.ok, false);
    console.log('7. Binance-style Rating + Anti-duplicate check OK');

    // 8. Reconnect via Stranger Code
    const reconA = waitForEvent(clientA, 'chat:started');
    const reconB = waitForEvent(clientB, 'chat:started');
    const joinA = await emitAck(clientA, 'code:join', { code: codeA.code });
    assert.strictEqual(joinA.status, 'waiting');
    const joinB = await emitAck(clientB, 'code:join', { code: codeA.code });
    assert.strictEqual(joinB.status, 'connected');
    await Promise.all([reconA, reconB]);
    clientA.emit('chat:end');
    console.log('8. Stranger Code Private Reconnect OK');

    // 9. Burn Stranger Code
    const burnRes = await emitAck(clientA, 'code:burn', { code: codeA.code });
    assert.strictEqual(burnRes.ok, true);
    const joinAfterBurn = await emitAck(clientB, 'code:join', { code: codeA.code });
    assert.strictEqual(joinAfterBurn.ok, false);
    console.log('9. Burn Stranger Code OK');

    // 10. Recovery Key Restore
    clientC = io(URL);
    await waitForEvent(clientC, 'connect');
    const restored = await emitAck(clientC, 'auth:restore', { recoveryKey: authB.newRecoveryKey });
    assert.strictEqual(restored.ok, true);
    assert.strictEqual(restored.userId, authB.userId);
    assert.strictEqual(restored.trust.positiveCount, 1);
    assert.strictEqual(restored.trust.score, 100);
    console.log('10. Recovery Key Restore & Trust Score persistence OK (100% Positive)');

    console.log('\n✅ ALL 10 END-TO-END TESTS PASSED!');
  } finally {
    if (clientA) clientA.close();
    if (clientB) clientB.close();
    if (clientC) clientC.close();
    srv.kill();
  }
}

run().catch((err) => {
  console.error('❌ E2E Test Failed:', err);
  process.exit(1);
});
