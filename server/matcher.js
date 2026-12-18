// Smart Bangladesh-wide keyword/campus/profession + gender matching queue

function toLowerSet(arr) {
  return new Set((arr || []).map((t) => String(t).trim().toLowerCase()).filter(Boolean));
}

function genderMatches(myGender, partnerTargetGender) {
  if (!partnerTargetGender || partnerTargetGender === 'any') return true;
  return myGender === partnerTargetGender;
}

/**
 * Checks if two waiting entries can match and returns the list of matched tags.
 * Rules:
 * - Mutual gender preference must match.
 * - If A sets targetTags (e.g., ["RU"]), B's myTags (or B's targetTags) must include at least one of A's targetTags.
 * - Same in reverse for B's targetTags.
 * - If neither sets targetTags (All Bangladesh), they can match directly and any overlapping myTags are highlighted.
 */
function checkCompatibility(a, b) {
  if (a.userId === b.userId) return null;
  if (a.socketId === b.socketId) return null;

  // Cooldown: don't immediately re-match with the exact same user they just skipped/left
  if (a.recentPartners.has(b.userId) || b.recentPartners.has(a.userId)) {
    return null;
  }

  // Mutual gender check
  if (!genderMatches(a.myGender, b.targetGender)) return null;
  if (!genderMatches(b.myGender, a.targetGender)) return null;

  const aMy = toLowerSet(a.myTags);
  const bMy = toLowerSet(b.myTags);
  const aTarget = a.widened ? new Set() : toLowerSet(a.targetTags);
  const bTarget = b.widened ? new Set() : toLowerSet(b.targetTags);

  const matchedTagsMap = new Map();

  // Check A's desired target tags against B's profile tags
  if (aTarget.size > 0) {
    let ok = false;
    for (const tag of b.myTags) {
      const low = tag.toLowerCase();
      if (aTarget.has(low)) {
        ok = true;
        matchedTagsMap.set(low, tag);
      }
    }
    if (!ok) return null;
  }

  // Check B's desired target tags against A's profile tags
  if (bTarget.size > 0) {
    let ok = false;
    for (const tag of a.myTags) {
      const low = tag.toLowerCase();
      if (bTarget.has(low)) {
        ok = true;
        matchedTagsMap.set(low, tag);
      }
    }
    if (!ok) return null;
  }

  // Also collect common profile tags (e.g., both are "Developer" or "RU")
  for (const tag of a.myTags) {
    const low = tag.toLowerCase();
    if (bMy.has(low)) {
      matchedTagsMap.set(low, tag);
    }
  }

  return {
    matchedTags: Array.from(matchedTagsMap.values()),
    score: matchedTagsMap.size * 10 + (a.targetTags.length > 0 && b.targetTags.length > 0 ? 5 : 0)
  };
}

class MatchingQueue {
  constructor() {
    this.queue = []; // Array of waiting entries
  }

  add(entry) {
    this.removeBySocket(entry.socketId);
    this.queue.push({
      ...entry,
      widened: false,
      joinedAt: Date.now()
    });
  }

  removeBySocket(socketId) {
    const idx = this.queue.findIndex((item) => item.socketId === socketId);
    if (idx !== -1) {
      return this.queue.splice(idx, 1)[0];
    }
    return null;
  }

  widen(socketId) {
    const entry = this.queue.find((item) => item.socketId === socketId);
    if (entry) {
      entry.widened = true;
      entry.targetGender = 'any';
      return entry;
    }
    return null;
  }

  findBestMatchFor(socketId) {
    const entry = this.queue.find((item) => item.socketId === socketId);
    if (!entry) return null;

    let bestCandidate = null;
    let bestResult = null;

    for (const candidate of this.queue) {
      if (candidate.socketId === socketId) continue;
      const result = checkCompatibility(entry, candidate);
      if (result) {
        if (!bestResult || result.score > bestResult.score) {
          bestCandidate = candidate;
          bestResult = result;
        }
      }
    }

    if (bestCandidate) {
      this.removeBySocket(entry.socketId);
      this.removeBySocket(bestCandidate.socketId);
      return {
        a: entry,
        b: bestCandidate,
        matchedTags: bestResult.matchedTags
      };
    }

    return null;
  }

  size() {
    return this.queue.length;
  }
}

module.exports = { MatchingQueue };
