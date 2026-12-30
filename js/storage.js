/**
 * Local storage persistence for CivicPath U.S. Civics Test Prep.
 * All user data (address, progress, bookmarks, overrides) stays 100% local in the browser.
 */

const STORAGE_KEY = 'civicpath_state_v1';
const LIVE_CONGRESS_CACHE_KEY = 'civicpath_live_congress_v1';
const LIVE_CONGRESS_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

const DEFAULT_STATE = {
  testVersion: '2025', // '2025' (128Q) | '2008' (100Q)
  only6520: false,
  theme: 'light',
  autoSpeak: false,
  voiceURI: '',
  voiceRegistryVersion: 2,
  speechRate: 0.96,
  sttModelId: 'onnx-community/whisper-base',
  location: null,
  // location shape:
  // {
  //   inputAddress: string,
  //   matchedAddress: string,
  //   stateCode: string,
  //   stateName: string,
  //   district: string, // "0" for at-large/DC/territory, or "1".."52"
  //   districtLabel: string,
  //   lookupSource: 'census' | 'nominatim+census' | 'manual',
  //   resolvedAt: string
  // }
  overrides: {
    // Optional user overrides if an official recently changed
    senators: null,      // string[] or null
    representative: null, // string or null
    governor: null,      // string or null
    president: null,
    vicePresident: null,
    speaker: null,
    chiefJustice: null
  },
  progress: {
    '2025': { mastered: [], review: [], bookmarked: [] },
    '2008': { mastered: [], review: [], bookmarked: [] }
  },
  stats: {
    quizzesCompleted: 0,
    questionsAnswered: 0,
    questionsCorrect: 0,
    bestStreak: 0,
    currentStreak: 0
  }
};

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

export function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return deepClone(DEFAULT_STATE);
    const parsed = JSON.parse(raw);
    if (!parsed.voiceRegistryVersion || parsed.voiceRegistryVersion < 2) {
      parsed.voiceURI = '';
      parsed.voiceRegistryVersion = 2;
    }
    return {
      ...deepClone(DEFAULT_STATE),
      ...parsed,
      overrides: {
        ...DEFAULT_STATE.overrides,
        ...(parsed.overrides || {})
      },
      progress: {
        '2025': {
          mastered: parsed.progress?.['2025']?.mastered || [],
          review: parsed.progress?.['2025']?.review || [],
          bookmarked: parsed.progress?.['2025']?.bookmarked || []
        },
        '2008': {
          mastered: parsed.progress?.['2008']?.mastered || [],
          review: parsed.progress?.['2008']?.review || [],
          bookmarked: parsed.progress?.['2008']?.bookmarked || []
        }
      },
      stats: {
        ...DEFAULT_STATE.stats,
        ...(parsed.stats || {})
      }
    };
  } catch {
    return deepClone(DEFAULT_STATE);
  }
}

export function saveState(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors in private browsing
  }
}

export function loadCachedLiveCongress() {
  try {
    const raw = localStorage.getItem(LIVE_CONGRESS_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed.fetchedAt || Date.now() - parsed.fetchedAt > LIVE_CONGRESS_TTL_MS) {
      return null;
    }
    return parsed.data || null;
  } catch {
    return null;
  }
}

export function saveCachedLiveCongress(data) {
  try {
    localStorage.setItem(
      LIVE_CONGRESS_CACHE_KEY,
      JSON.stringify({ fetchedAt: Date.now(), data })
    );
  } catch {
    // Ignore
  }
}

export function resetProgress(state, version) {
  state.progress[version] = { mastered: [], review: [], bookmarked: [] };
  saveState(state);
}

export function recordAnswerStat(state, isCorrect) {
  state.stats.questionsAnswered += 1;
  if (isCorrect) {
    state.stats.questionsCorrect += 1;
    state.stats.currentStreak += 1;
    if (state.stats.currentStreak > state.stats.bestStreak) {
      state.stats.bestStreak = state.stats.currentStreak;
    }
  } else {
    state.stats.currentStreak = 0;
  }
  saveState(state);
}
