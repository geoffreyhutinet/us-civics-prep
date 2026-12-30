/**
 * CivicPath — Main Application Controller
 * Coordinates:
 * - Official 2025 (128Q) & 2008 (100Q) USCIS question banks + 65/20 filter
 * - Zero-API-key U.S. address lookup + manual fallback + live Congress sync + overrides
 * - Card Notes (3D Flashcard Deck + Searchable All-Notes Grid)
 * - Multiple Choice (Practice Quiz + Official USCIS Early-Stop Exam Simulator)
 * - Type Your Answer (Smart USCIS Grading + Hint + Voice Dictation + Self-Override)
 */

import {
  loadState,
  saveState,
  resetProgress,
  recordAnswerStat
} from './storage.js';
import {
  resolveAddress,
  mergeLiveCongressData,
  getResolvedOfficials
} from './addressLookup.js';
import {
  resolveQuestion,
  buildMultipleChoiceOptions
} from './questionResolver.js';
import { gradeTypedAnswer } from './answerMatcher.js?v=5';
import {
  speakText,
  stopSpeaking,
  DEFAULT_NEURAL_VOICE_ID,
  DEFAULT_STT_MODEL_ID,
  normalizeStoredVoiceURI,
  setGlobalVoicePrefs,
  setPreferredSttModel,
  onNeuralVoiceStatus,
  onWhisperStatus,
  releasePersistentMic,
  isDictationSupported,
  startDictation,
  stopDictation
} from './speech.js?v=5';
import { createOralInterviewController } from './oralInterview.js?v=5';
import { createEnglishTestController } from './englishTest.js?v=5';

// ==================== App State ====================
let appState = loadState();
let banks = { '2025': null, '2008': null };
let officialsData = null;

let activeMode = 'cards'; // 'all' | 'cards' | 'mc' | 'type' | 'oral' | 'reading' | 'writing'
let cardsSubView = 'deck'; // 'deck' | 'list'
let hideAllAnswers = false;
let filterCategory = 'all';
let filterStatus = 'all';
let filterSearch = '';
let oralController = null;
let englishController = null;

// Flashcard Deck Runtime
let deckOrder = [];
let deckIndex = 0;
let isCardFlipped = false;

// Quiz Runtime (shared structure for MC and Type)
let mcSession = null;
let typeSession = null;

// ==================== DOM Helpers ====================
const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

// ==================== Data Access ====================
function getCurrentBank() {
  return banks[appState.testVersion];
}

function getVersionProgress() {
  return appState.progress[appState.testVersion];
}

function getAllResolvedQuestions() {
  const bank = getCurrentBank();
  if (!bank || !officialsData) return [];
  return bank.questions.map((q) =>
    resolveQuestion(q, appState.location, officialsData, appState.overrides)
  );
}

function getFilteredQuestions() {
  const all = getAllResolvedQuestions();
  const prog = getVersionProgress();
  const qSearch = filterSearch.trim().toLowerCase();

  return all.filter((q) => {
    if (appState.only6520 && !q.is6520) return false;

    if (filterCategory === 'local_officials') {
      if (!q.dynamicType) return false;
    } else if (filterCategory !== 'all') {
      if (q.category !== filterCategory) return false;
    }

    if (filterStatus === 'mastered' && !prog.mastered.includes(q.id)) return false;
    if (filterStatus === 'unmastered' && prog.mastered.includes(q.id)) return false;
    if (filterStatus === 'review' && !prog.review.includes(q.id)) return false;
    if (filterStatus === 'bookmarked' && !prog.bookmarked.includes(q.id)) return false;

    if (qSearch) {
      const haystack = `${q.id} ${q.question} ${q.category} ${q.subcategory} ${q.displayAnswers.join(' ')}`.toLowerCase();
      if (!haystack.includes(qSearch)) return false;
    }

    return true;
  });
}

// ==================== Initialization ====================
async function init() {
  applyTheme();
  setGlobalVoicePrefs({
    voiceURI: normalizeStoredVoiceURI(appState.voiceURI || DEFAULT_NEURAL_VOICE_ID),
    rate: appState.speechRate || 0.96
  });
  setPreferredSttModel(appState.sttModelId || DEFAULT_STT_MODEL_ID);

  let toastHideTimer = null;
  const handleModelStatusToast = (info) => {
    const toast = $('voice-toast');
    const textEl = $('voice-toast-text');
    const trackEl = $('voice-toast-track');
    const fillEl = $('voice-toast-fill');
    if (!toast || !textEl) return;

    if (toastHideTimer) {
      clearTimeout(toastHideTimer);
      toastHideTimer = null;
    }

    toast.classList.remove('hidden');
    textEl.textContent = info.message || 'Preparing local AI audio model...';

    if (info.state === 'downloading' || info.state === 'initializing') {
      trackEl.classList.remove('hidden');
      fillEl.style.width = `${info.percent ?? 50}%`;
    } else if (info.state === 'ready') {
      fillEl.style.width = '100%';
      oralController?.populateVoicePicker?.();
      toastHideTimer = setTimeout(() => {
        toast.classList.add('hidden');
      }, 2400);
    }
  };

  onNeuralVoiceStatus(handleModelStatusToast);
  onWhisperStatus(handleModelStatusToast);

  oralController = createOralInterviewController({
    getAppState: () => appState,
    onSaveVoicePrefs: ({ voiceURI, rate, sttModelId }) => {
      appState.voiceURI = voiceURI;
      appState.speechRate = rate;
      if (sttModelId) appState.sttModelId = sttModelId;
      saveState(appState);
    },
    getBank: () => getCurrentBank(),
    getAllResolvedQuestions,
    getSimFormat,
    onRecordAnswer: (isCorrect, opts = {}) => {
      if (opts.adjustCorrection) {
        appState.stats.questionsCorrect += 1;
        saveState(appState);
      } else {
        recordAnswerStat(appState, isCorrect);
      }
      renderProgressSummary();
    },
    onFlagMissed: (ids) => {
      const prog = getVersionProgress();
      for (const id of ids) {
        if (!prog.review.includes(id)) {
          prog.review.push(id);
          prog.mastered = prog.mastered.filter((x) => x !== id);
        }
      }
      saveState(appState);
      renderProgressSummary();
    },
    onFocusAddress: focusAddressInput
  });

  englishController = createEnglishTestController({
    onRecordStat: (isCorrect, opts = {}) => {
      if (opts.adjustCorrection) {
        appState.stats.questionsCorrect += 1;
        saveState(appState);
      } else {
        recordAnswerStat(appState, isCorrect);
      }
      renderProgressSummary();
    }
  });

  bindEvents();
  oralController.bindEvents();
  englishController.bindEvents();

  try {
    const [b2025, b2008, baseOfficials, englishData] = await Promise.all([
      fetch('./data/questions-2025.json').then((r) => r.json()),
      fetch('./data/questions-2008.json').then((r) => r.json()),
      fetch('./data/officials.json').then((r) => r.json()),
      fetch('./data/english-test.json').then((r) => r.json())
    ]);
    banks['2025'] = b2025;
    banks['2008'] = b2008;
    officialsData = baseOfficials;
    englishController.setData(englishData);

    populateManualStateSelect();
    renderAll();

    // Background refresh of live Congress members from unitedstates.github.io
    mergeLiveCongressData(baseOfficials).then((merged) => {
      if (merged && merged.liveSynced) {
        officialsData = merged;
        populateManualDistrictSelect();
        renderLocationPanel();
        renderCardsMode();
        renderAllQuestionsMode();
      }
    });
  } catch (err) {
    console.error('Failed to initialize CivicPath data:', err);
    $('fc-question').textContent = 'Error loading official USCIS datasets. Please refresh the page.';
  }
}

// ==================== Theme & Header ====================
function applyTheme() {
  document.documentElement.setAttribute('data-theme', appState.theme);
  $('theme-icon').textContent = appState.theme === 'dark' ? '☀' : '☾';
}

function renderHeaderControls() {
  $('btn-version-2025').classList.toggle('active', appState.testVersion === '2025');
  $('btn-version-2008').classList.toggle('active', appState.testVersion === '2008');
  $('btn-toggle-6520').setAttribute('aria-pressed', String(appState.only6520));
  $('banner-6520').classList.toggle('hidden', !appState.only6520);
}

function focusAddressInput() {
  renderLocationPanel(true);
  const card = $('location-card');
  card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  card.classList.remove('attention-pulse');
  void card.offsetWidth;
  card.classList.add('attention-pulse');
  setTimeout(() => {
    $('address-input').focus();
  }, 260);
}

function renderProgressSummary() {
  const bank = getCurrentBank();
  if (!bank) return;
  const relevantIds = bank.questions
    .filter((q) => !appState.only6520 || q.is6520)
    .map((q) => q.id);
  const prog = getVersionProgress();
  const masteredCount = relevantIds.filter((id) => prog.mastered.includes(id)).length;
  const total = relevantIds.length;
  const pct = total > 0 ? Math.round((masteredCount / total) * 100) : 0;

  $('stat-mastered').textContent = `${masteredCount} / ${total}`;
  $('progress-bar-fill').style.width = `${pct}%`;

  const answered = appState.stats.questionsAnswered;
  const correct = appState.stats.questionsCorrect;
  $('stat-accuracy').textContent =
    answered > 0 ? `${Math.round((correct / answered) * 100)}%` : '—';
}

function populateCategoryFilter() {
  const bank = getCurrentBank();
  if (!bank) return;
  const categories = [...new Set(bank.questions.map((q) => q.category))];
  const sel = $('filter-category');
  const prev = filterCategory;
  sel.innerHTML = `
    <option value="all">All Topics</option>
    <option value="local_officials">📍 My Local & Current Officials</option>
    ${categories.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('')}
  `;
  if ([...sel.options].some((o) => o.value === prev)) {
    sel.value = prev;
  } else {
    filterCategory = 'all';
    sel.value = 'all';
  }
}

// ==================== Location & Officials Panel ====================
function populateManualStateSelect() {
  if (!officialsData) return;
  const sel = $('manual-state-select');
  const states = Object.values(officialsData.states).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  sel.innerHTML = states
    .map((s) => `<option value="${s.code}">${escapeHtml(s.name)} (${s.code})</option>`)
    .join('');

  if (appState.location?.stateCode && officialsData.states[appState.location.stateCode]) {
    sel.value = appState.location.stateCode;
  } else {
    sel.value = 'CA';
  }
  populateManualDistrictSelect();
}

function populateManualDistrictSelect() {
  if (!officialsData) return;
  const stCode = $('manual-state-select').value;
  const st = officialsData.states[stCode];
  const distSel = $('manual-district-select');
  if (!st) return;

  const keys = Object.keys(st.representatives || {}).sort((a, b) => Number(a) - Number(b));
  if (keys.length === 0) {
    distSel.innerHTML = `<option value="0">At-Large / Default</option>`;
    return;
  }

  distSel.innerHTML = keys
    .map((k) => {
      const rep = st.representatives[k];
      const label =
        k === '0'
          ? st.isDC || st.isTerritory
            ? `${rep.role} — ${rep.name}`
            : `At-Large — ${rep.name}`
          : `District ${k} — ${rep.name}`;
      return `<option value="${k}">${escapeHtml(label)}</option>`;
    })
    .join('');

  if (
    appState.location?.stateCode === stCode &&
    keys.includes(String(appState.location.district))
  ) {
    distSel.value = String(appState.location.district);
  }
}

function showAddressFeedback(msg, kind = 'info') {
  const el = $('address-feedback');
  if (!msg) {
    el.classList.add('hidden');
    return;
  }
  el.textContent = msg;
  el.className = `address-feedback ${kind}`;
}

function renderLocationPanel(forceExpandForm = false) {
  if (!officialsData) return;
  const profile = getResolvedOfficials(appState.location, officialsData, appState.overrides);
  const pill = $('location-status-pill');
  const title = $('location-title');
  const formWrap = $('location-form-wrap');
  const summaryWrap = $('officials-summary');
  const changeBtn = $('btn-toggle-location-form');

  if (profile.hasLocation && profile.local) {
    const loc = profile.local;
    pill.textContent = '✓ Personalized for Your Address';
    pill.classList.add('resolved');
    title.textContent = `${loc.stateName} · ${loc.districtLabel}`;
    changeBtn.classList.remove('hidden');

    if (forceExpandForm) {
      formWrap.classList.remove('hidden');
      changeBtn.textContent = 'Hide Form';
    } else {
      formWrap.classList.add('hidden');
      changeBtn.textContent = 'Change Address';
    }

    summaryWrap.classList.remove('hidden');
    $('matched-address-text').textContent =
      appState.location.matchedAddress || `${loc.stateName} (${loc.districtLabel})`;
    $('officials-freshness').textContent = officialsData.liveSynced
      ? 'Congress live-synced'
      : `Officials snapshot: ${officialsData.updatedAt}`;

    const senText =
      loc.isDC || loc.isTerritory
        ? `None (${loc.stateName} has no U.S. Senators)`
        : loc.senators.map((s) => s.name).join(' · ') || 'Not listed';

    const repText = loc.representative
      ? loc.representative.name
      : 'Seat currently vacant / check override';
    const repSub = loc.representative
      ? `${loc.representative.role} (${loc.stateCode}-${loc.district === '0' ? 'AL' : loc.district})`
      : `${loc.stateCode}-${loc.district}`;

    const govText = loc.isDC ? 'None (D.C. has no Governor)' : loc.governor || '—';
    const capText = loc.isDC ? 'None (D.C. is not a state)' : loc.capital || '—';

    const tiles = [
      { label: 'State Capital', value: capText, sub: loc.stateName },
      { label: 'Governor', value: govText, sub: loc.isDC ? 'Per USCIS rules' : `${loc.stateName}` },
      { label: 'U.S. Senators', value: senText, sub: 'Name either one on test' },
      { label: 'U.S. Representative', value: repText, sub: repSub },
      {
        label: 'Federal Leaders',
        value: `${profile.federal.president.name} · ${profile.federal.vicePresident.name}`,
        sub: `Speaker: ${profile.federal.speaker.name} · CJ: ${profile.federal.chiefJustice.name}`
      }
    ];

    $('officials-grid').innerHTML = tiles
      .map(
        (t) => `
      <div class="official-tile">
        <div class="official-tile-label">${escapeHtml(t.label)}</div>
        <div class="official-tile-value">${escapeHtml(t.value)}</div>
        <div class="official-tile-sub">${escapeHtml(t.sub)}</div>
      </div>`
      )
      .join('');
  } else {
    pill.textContent = 'Personalize by Address';
    pill.classList.remove('resolved');
    title.textContent = 'Enter your U.S. address to unlock your local answers';
    changeBtn.classList.add('hidden');
    formWrap.classList.remove('hidden');
    summaryWrap.classList.add('hidden');
  }
}

async function handleAddressLookup(addressStr) {
  const btn = $('btn-lookup-address');
  btn.disabled = true;
  btn.textContent = 'Looking up...';
  showAddressFeedback('Pinpointing your state and congressional district via U.S. Census Bureau...', 'info');

  try {
    const resolved = await resolveAddress(addressStr, officialsData);
    appState.location = resolved;
    // Clear local overrides when changing to a brand-new address
    appState.overrides.senators = null;
    appState.overrides.representative = null;
    appState.overrides.governor = null;
    saveState(appState);

    showAddressFeedback('', 'info');
    populateManualStateSelect();
    renderLocationPanel(false);
    renderCardsMode();
    renderAllQuestionsMode();
    renderMcSetupDescriptions();
    renderTypeSetupDescriptions();
    oralController?.renderSetup();
    if (mcSession) renderMcQuestion();
    if (typeSession) renderTypeQuestion();
  } catch (err) {
    showAddressFeedback(err.message || 'Could not resolve address.', 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Look Up';
  }
}

// ==================== Mode Switching ====================
function setActiveMode(mode) {
  stopSpeaking();
  stopDictation(false);
  if (activeMode === 'type' && mode !== 'type') {
    releasePersistentMic();
  }
  if (activeMode === 'oral' && mode !== 'oral') {
    oralController?.stopSession(true);
  }
  if ((activeMode === 'reading' || activeMode === 'writing') && mode !== activeMode) {
    englishController?.stopAll();
  }
  activeMode = mode;

  document.querySelectorAll('.mode-tab').forEach((btn) => {
    const isAct = btn.dataset.mode === mode;
    btn.classList.toggle('active', isAct);
    btn.setAttribute('aria-selected', String(isAct));
  });

  $('panel-all').classList.toggle('hidden', mode !== 'all');
  $('panel-cards').classList.toggle('hidden', mode !== 'cards');
  $('panel-mc').classList.toggle('hidden', mode !== 'mc');
  $('panel-type').classList.toggle('hidden', mode !== 'type');
  $('panel-oral').classList.toggle('hidden', mode !== 'oral');
  $('panel-reading').classList.toggle('hidden', mode !== 'reading');
  $('panel-writing').classList.toggle('hidden', mode !== 'writing');

  // Show filters bar only for civics browsing/drilling modes
  const hideFilters = mode === 'oral' || mode === 'reading' || mode === 'writing';
  $('filters-bar').classList.toggle('hidden', hideFilters);
  $('search-wrap').classList.toggle('hidden', mode !== 'cards' && mode !== 'all');

  if (mode === 'all') renderAllQuestionsMode();
  if (mode === 'cards') renderCardsMode();
  if (mode === 'mc') renderMcSetupDescriptions();
  if (mode === 'type') renderTypeSetupDescriptions();
  if (mode === 'oral') oralController?.renderSetup();
}

// ==================== MODE 0: ALL QUESTIONS (STUDY GUIDE) ====================
function renderAllQuestionsMode() {
  const filtered = getFilteredQuestions();
  $('pool-count').textContent = `${filtered.length} question${filtered.length === 1 ? '' : 's'}`;

  const container = $('all-questions-container');
  const jumpWrap = $('all-q-jump-pills');
  const prog = getVersionProgress();

  const hideBtn = $('btn-toggle-hide-answers');
  hideBtn.setAttribute('aria-pressed', String(hideAllAnswers));
  hideBtn.textContent = hideAllAnswers ? '👁️ Show All Answers' : '👁️ Hide Answers (Self-Test)';

  if (filtered.length === 0) {
    jumpWrap.innerHTML = '';
    container.innerHTML = `<div class="empty-state">No questions match your current filters.</div>`;
    return;
  }

  // Group by official USCIS category & subcategory
  const groups = new Map();
  for (const q of filtered) {
    const key = `${q.category} — ${q.subcategory}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(q);
  }

  // Section jump pills
  const uniqueCats = [...new Set(filtered.map((q) => q.category))];
  jumpWrap.innerHTML = uniqueCats
    .map(
      (cat, idx) =>
        `<button type="button" class="chip-btn js-jump-section" data-target="sec-cat-${idx}">${escapeHtml(cat)}</button>`
    )
    .join('');

  const seenCatAnchor = new Set();
  let html = '';

  for (const [groupTitle, items] of groups.entries()) {
    const catName = items[0].category;
    const catIdx = uniqueCats.indexOf(catName);
    let anchorAttr = '';
    if (!seenCatAnchor.has(catName)) {
      seenCatAnchor.add(catName);
      anchorAttr = `id="sec-cat-${catIdx}"`;
    }

    html += `
      <div class="study-section-group" ${anchorAttr}>
        <div class="study-section-heading">
          <h3>${escapeHtml(groupTitle)}</h3>
          <span class="study-section-count">${items.length} question${items.length === 1 ? '' : 's'}</span>
        </div>
        ${items
          .map((q) => {
            const isMastered = prog.mastered.includes(q.id);
            const isReview = prog.review.includes(q.id);
            const isBm = prog.bookmarked.includes(q.id);
            return `
            <article class="study-row">
              <div>
                <div class="study-row-meta">
                  <span class="card-qnum">#${q.id}</span>
                  ${q.is6520 ? '<span class="badge badge-star">★ 65/20</span>' : ''}
                  ${q.isPersonalized ? '<span class="badge badge-personal">📍 Personalized</span>' : ''}
                  ${q.needsAddress ? '<span class="badge badge-warn">🔒 Address Required</span>' : ''}
                  ${!q.needsAddress && isMastered ? '<span class="badge badge-mastered">✓ Mastered</span>' : ''}
                  ${!q.needsAddress && isReview ? '<span class="badge badge-review">Review</span>' : ''}
                </div>
                <h4 class="study-row-q">${escapeHtml(q.question)}</h4>
                ${
                  q.needsAddress
                    ? `<div class="note-locked-inline">
                         <span>🔒 Enter your U.S. address above to unlock your personalized answer.</span>
                         <button type="button" class="btn btn-primary btn-sm js-focus-address">📍 Enter Address</button>
                       </div>`
                    : `<ul class="study-row-answers${hideAllAnswers ? ' answers-blurred' : ''}" data-qid="${q.id}">
                         ${q.displayAnswers.map((a) => `<li>${escapeHtml(a)}</li>`).join('')}
                       </ul>`
                }
              </div>
              <div class="study-row-controls">
                <button type="button" class="btn btn-ghost btn-sm study-speak-btn" data-id="${q.id}" title="Read question aloud">🔊 Listen</button>
                <button type="button" class="btn btn-ghost btn-sm study-bm-btn" data-id="${q.id}">${isBm ? '★ Saved' : '☆ Save'}</button>
                <button type="button" class="btn btn-secondary btn-sm study-master-btn" data-id="${q.id}" ${q.needsAddress ? 'disabled title="Enter your address first"' : ''}>${isMastered ? '✓ Mastered' : 'Mark Mastered'}</button>
              </div>
            </article>`;
          })
          .join('')}
      </div>
    `;
  }

  container.innerHTML = html;
}

// ==================== MODE 1: CARD NOTES ====================
function syncDeckOrder(keepCurrentId = true) {
  const filtered = getFilteredQuestions();
  const prevId = keepCurrentId && deckOrder[deckIndex] ? deckOrder[deckIndex].id : null;
  deckOrder = filtered;
  if (prevId !== null) {
    const idx = deckOrder.findIndex((q) => q.id === prevId);
    deckIndex = idx >= 0 ? idx : 0;
  } else {
    deckIndex = 0;
  }
  if (deckIndex >= deckOrder.length) deckIndex = Math.max(0, deckOrder.length - 1);
}

function renderCardsMode() {
  syncDeckOrder(true);
  const filtered = deckOrder;
  $('pool-count').textContent = `${filtered.length} question${filtered.length === 1 ? '' : 's'}`;

  $('btn-cards-flip-view').classList.toggle('active', cardsSubView === 'deck');
  $('btn-cards-list-view').classList.toggle('active', cardsSubView === 'list');
  $('deck-actions').classList.toggle('hidden', cardsSubView !== 'deck');
  $('flashcard-deck-view').classList.toggle('hidden', cardsSubView !== 'deck');
  $('all-notes-view').classList.toggle('hidden', cardsSubView !== 'list');

  if (cardsSubView === 'deck') {
    renderFlashcard();
  } else {
    renderAllNotesList(filtered);
  }
}

function renderFlashcard() {
  const cardEl = $('flashcard');
  const prog = getVersionProgress();

  if (deckOrder.length === 0) {
    $('card-counter').textContent = '0 of 0';
    $('card-badges').innerHTML = '';
    $('fc-qnum').textContent = 'No Matching Questions';
    $('fc-category').textContent = '';
    $('fc-question').textContent = 'No questions match your current filters. Try switching Status to "All Questions" or clearing search.';
    $('fc-requirement').classList.add('hidden');
    $('fc-answers-list').innerHTML = '';
    cardEl.classList.remove('flipped');
    return;
  }

  const q = deckOrder[deckIndex];
  isCardFlipped = false;
  cardEl.classList.remove('flipped');

  $('card-counter').textContent = `Card ${deckIndex + 1} of ${deckOrder.length}`;

  const badges = [];
  if (q.is6520) badges.push('<span class="badge badge-star">★ 65/20</span>');
  if (q.isPersonalized) badges.push('<span class="badge badge-personal">📍 Personalized</span>');
  if (q.needsAddress) badges.push('<span class="badge badge-warn">🔒 Address Required</span>');
  if (prog.mastered.includes(q.id)) badges.push('<span class="badge badge-mastered">✓ Mastered</span>');
  if (prog.review.includes(q.id)) badges.push('<span class="badge badge-review">Needs Review</span>');
  $('card-badges').innerHTML = badges.join('');

  $('fc-qnum').textContent = `Question #${q.id}`;
  $('fc-qnum-back').textContent = q.needsAddress
    ? `Question #${q.id} — Address Required`
    : `Question #${q.id} — Official USCIS Answer`;
  $('fc-category').textContent = `${q.category} · ${q.subcategory}`;
  $('fc-question').textContent = q.question;
  $('fc-question-back').textContent = q.question;

  const reqEl = $('fc-requirement');
  reqEl.classList.remove('hidden');
  reqEl.textContent = q.needsAddress
    ? '🔒 Enter your U.S. address above to unlock this answer'
    : q.requiredCount > 1
      ? `Provide ${q.requiredCount} answers`
      : q.displayAnswers.length > 1
        ? `Give any 1 of ${q.displayAnswers.length} official answers`
        : '1 official answer';

  const ansList = $('fc-answers-list');
  const lockedBox = $('fc-locked-box');
  const noteBox = $('fc-note-box');

  if (q.needsAddress) {
    ansList.innerHTML = '';
    ansList.classList.add('hidden');
    lockedBox.classList.remove('hidden');
    noteBox.classList.add('hidden');
  } else {
    lockedBox.classList.add('hidden');
    ansList.classList.remove('hidden');
    ansList.className = `official-answers-list${q.displayAnswers.length >= 10 ? ' compact' : ''}`;
    ansList.innerHTML = q.displayAnswers.map((a) => `<li>${escapeHtml(a)}</li>`).join('');

    if (q.note) {
      noteBox.textContent = q.note;
      noteBox.classList.remove('hidden');
    } else {
      noteBox.classList.add('hidden');
    }
  }

  // Bookmark & status button active states (lock mastery controls when address is missing)
  const isBm = prog.bookmarked.includes(q.id);
  const bmBtn = $('fc-bookmark-btn');
  bmBtn.textContent = isBm ? '★' : '☆';
  bmBtn.classList.toggle('bookmarked', isBm);

  $('btn-mark-mastered').disabled = !!q.needsAddress;
  $('btn-mark-review').disabled = !!q.needsAddress;
  $('btn-mark-mastered').classList.toggle('active', !q.needsAddress && prog.mastered.includes(q.id));
  $('btn-mark-review').classList.toggle('active', !q.needsAddress && prog.review.includes(q.id));

  $('btn-prev-card').disabled = deckIndex === 0;
  $('btn-next-card').disabled = deckIndex === deckOrder.length - 1;

  if (appState.autoSpeak) {
    speakText(q.question);
  }
}

function renderAllNotesList(questions) {
  const container = $('all-notes-view');
  const prog = getVersionProgress();

  if (questions.length === 0) {
    container.innerHTML = `<div class="empty-state" style="grid-column: 1 / -1">No questions match your current filters.</div>`;
    return;
  }

  container.innerHTML = questions
    .map((q) => {
      const isMastered = prog.mastered.includes(q.id);
      const isReview = prog.review.includes(q.id);
      const isBm = prog.bookmarked.includes(q.id);
      return `
      <article class="note-card">
        <div class="note-card-header">
          <span class="card-qnum">#${q.id} · ${escapeHtml(q.subcategory)}</span>
          <div style="display:flex;gap:4px;align-items:center">
            ${q.is6520 ? '<span class="badge badge-star">★</span>' : ''}
            ${q.isPersonalized ? '<span class="badge badge-personal">📍</span>' : ''}
            ${q.needsAddress ? '<span class="badge badge-warn">🔒 Address</span>' : ''}
            ${!q.needsAddress && isMastered ? '<span class="badge badge-mastered">✓</span>' : ''}
            ${!q.needsAddress && isReview ? '<span class="badge badge-review">Review</span>' : ''}
          </div>
        </div>
        <h4 class="note-card-q">${escapeHtml(q.question)}</h4>
        ${
          q.needsAddress
            ? `<div class="note-locked-inline">
                 <span>🔒 Enter your U.S. address above to unlock your personalized answer.</span>
                 <button type="button" class="btn btn-primary btn-sm js-focus-address">📍 Enter Address</button>
               </div>`
            : `<ul class="note-card-answers">
                 ${q.displayAnswers.map((a) => `<li>${escapeHtml(a)}</li>`).join('')}
               </ul>`
        }
        <div class="note-card-footer">
          <button type="button" class="btn btn-ghost btn-sm note-speak-btn" data-id="${q.id}">🔊 Listen</button>
          <div style="display:flex;gap:6px">
            <button type="button" class="btn btn-ghost btn-sm note-bm-btn" data-id="${q.id}">${isBm ? '★ Saved' : '☆ Save'}</button>
            <button type="button" class="btn btn-secondary btn-sm note-master-btn" data-id="${q.id}" ${q.needsAddress ? 'disabled title="Enter your address first"' : ''}>${isMastered ? '✓ Mastered' : 'Mark Mastered'}</button>
          </div>
        </div>
      </article>`;
    })
    .join('');
}

function toggleProgressFlag(qId, flag) {
  const prog = getVersionProgress();
  if (flag === 'mastered') {
    const idx = prog.mastered.indexOf(qId);
    if (idx >= 0) {
      prog.mastered.splice(idx, 1);
    } else {
      prog.mastered.push(qId);
      prog.review = prog.review.filter((id) => id !== qId);
    }
  } else if (flag === 'review') {
    const idx = prog.review.indexOf(qId);
    if (idx >= 0) {
      prog.review.splice(idx, 1);
    } else {
      prog.review.push(qId);
      prog.mastered = prog.mastered.filter((id) => id !== qId);
    }
  } else if (flag === 'bookmarked') {
    const idx = prog.bookmarked.indexOf(qId);
    if (idx >= 0) prog.bookmarked.splice(idx, 1);
    else prog.bookmarked.push(qId);
  }
  saveState(appState);
  renderProgressSummary();
}

// ==================== MODE 2: MULTIPLE CHOICE ====================
function getSimFormat() {
  const bank = getCurrentBank();
  return appState.only6520
    ? bank.testFormat.exemption6520
    : bank.testFormat.standard;
}

function renderMcSetupDescriptions() {
  const bank = getCurrentBank();
  if (!bank) return;
  const fmt = getSimFormat();
  const hasLoc = Boolean(appState.location?.stateCode);
  $('mc-version-desc').textContent = `${bank.title} — ${bank.appliesTo}.`;
  $('mc-address-banner').classList.toggle('hidden', hasLoc);
  $('mc-sim-desc').textContent = hasLoc
    ? `Up to ${fmt.totalQuestions} random official questions${appState.only6520 ? ' (65/20 starred pool)' : ''}. Stops early once you reach ${fmt.passingScore} correct (PASS) or ${fmt.maxWrong} incorrect.`
    : `Includes your state & local official questions — enter your U.S. address above to unlock the Official USCIS Simulation.`;
  $('btn-start-mc-sim').textContent = hasLoc
    ? 'Start Official Simulation'
    : '🔒 Enter Address to Unlock Simulation';
}

function startMcQuiz(isSim, countChoice) {
  const fmt = getSimFormat();
  const hasLoc = Boolean(appState.location?.stateCode);
  let pool;

  if (isSim) {
    if (!hasLoc) {
      focusAddressInput();
      return;
    }
    pool = getAllResolvedQuestions().filter((q) => (!appState.only6520 || q.is6520) && !q.needsAddress);
    pool = shuffleArray(pool).slice(0, fmt.totalQuestions);
  } else {
    if (!hasLoc && filterCategory === 'local_officials') {
      focusAddressInput();
      return;
    }
    pool = shuffleArray(getFilteredQuestions().filter((q) => !q.needsAddress));
    if (pool.length === 0) {
      if (!hasLoc) {
        focusAddressInput();
      } else {
        alert('No questions match your current filters. Adjust your filters first.');
      }
      return;
    }
    if (countChoice !== 'all') {
      pool = pool.slice(0, Number(countChoice));
    }
  }

  mcSession = {
    isSim,
    fmt,
    questions: pool,
    index: 0,
    correct: 0,
    wrong: 0,
    answeredCurrent: false,
    results: []
  };

  $('mc-setup').classList.add('hidden');
  $('mc-summary').classList.add('hidden');
  $('mc-active').classList.remove('hidden');
  renderMcQuestion();
}

function renderMcQuestion() {
  if (!mcSession) return;
  const q = resolveQuestion(
    mcSession.questions[mcSession.index],
    appState.location,
    officialsData,
    appState.overrides
  );
  mcSession.currentResolved = q;
  mcSession.answeredCurrent = false;

  const total = mcSession.questions.length;
  $('mc-mode-badge').textContent = mcSession.isSim
    ? 'Official USCIS Simulation'
    : 'Practice Quiz';
  $('mc-progress-text').textContent = `Question ${mcSession.index + 1} of ${total}`;
  $('mc-correct-count').textContent = String(mcSession.correct);
  $('mc-wrong-count').textContent = String(mcSession.wrong);
  $('mc-progress-fill').style.width = `${Math.round((mcSession.index / total) * 100)}%`;

  $('mc-qnum').textContent = `Question #${q.id}${q.is6520 ? ' ★' : ''}`;
  $('mc-question-text').textContent = q.question;

  const noteEl = $('mc-q-note');
  if (q.needsAddress) {
    noteEl.textContent = '📍 Tip: Enter your U.S. address above to get your real local official here.';
    noteEl.classList.remove('hidden');
  } else {
    noteEl.classList.add('hidden');
  }

  const options = buildMultipleChoiceOptions(
    q,
    appState.location,
    officialsData,
    appState.overrides
  );
  mcSession.currentOptions = options;
  const letters = ['A', 'B', 'C', 'D'];

  $('mc-options-list').innerHTML = options
    .map(
      (opt, idx) => `
    <button type="button" class="mc-option-btn" data-idx="${idx}">
      <span class="mc-option-letter">${letters[idx]}</span>
      <span>${escapeHtml(opt.label)}</span>
    </button>`
    )
    .join('');

  $('mc-feedback-box').classList.add('hidden');
}

function handleMcChoice(idx) {
  if (!mcSession || mcSession.answeredCurrent) return;
  mcSession.answeredCurrent = true;

  const chosen = mcSession.currentOptions[idx];
  const q = mcSession.currentResolved;
  const buttons = $('mc-options-list').querySelectorAll('.mc-option-btn');

  buttons.forEach((btn, i) => {
    btn.disabled = true;
    const opt = mcSession.currentOptions[i];
    if (opt.isCorrect) btn.classList.add('correct');
    else if (i === idx && !opt.isCorrect) btn.classList.add('wrong');
  });

  if (chosen.isCorrect) mcSession.correct += 1;
  else mcSession.wrong += 1;

  recordAnswerStat(appState, chosen.isCorrect);
  renderProgressSummary();

  mcSession.results.push({
    q,
    userAnswer: chosen.label,
    isCorrect: chosen.isCorrect
  });

  $('mc-correct-count').textContent = String(mcSession.correct);
  $('mc-wrong-count').textContent = String(mcSession.wrong);

  const fb = $('mc-feedback-box');
  fb.classList.remove('hidden', 'is-correct', 'is-wrong');
  fb.classList.add(chosen.isCorrect ? 'is-correct' : 'is-wrong');
  $('mc-feedback-title').textContent = chosen.isCorrect
    ? '✓ Correct!'
    : '✕ Not quite.';
  $('mc-official-list').innerHTML = q.displayAnswers
    .map((a) => `<li>${escapeHtml(a)}</li>`)
    .join('');

  // Check if simulation ends early (official USCIS pass/fail thresholds)
  const earlyPass = mcSession.isSim && mcSession.correct >= mcSession.fmt.passingScore;
  const earlyFail = mcSession.isSim && mcSession.wrong >= mcSession.fmt.maxWrong;
  const isLast = mcSession.index === mcSession.questions.length - 1;
  $('btn-mc-next').textContent =
    earlyPass || earlyFail || isLast ? 'View Results →' : 'Next Question →';
}

function advanceMcQuiz() {
  if (!mcSession) return;
  const earlyPass = mcSession.isSim && mcSession.correct >= mcSession.fmt.passingScore;
  const earlyFail = mcSession.isSim && mcSession.wrong >= mcSession.fmt.maxWrong;
  const isLast = mcSession.index >= mcSession.questions.length - 1;

  if (earlyPass || earlyFail || isLast) {
    appState.stats.quizzesCompleted += 1;
    saveState(appState);
    renderQuizSummary('mc', mcSession);
    return;
  }

  mcSession.index += 1;
  renderMcQuestion();
}

// ==================== MODE 3: TYPE YOUR ANSWER ====================
function renderTypeSetupDescriptions() {
  const bank = getCurrentBank();
  if (!bank) return;
  const fmt = getSimFormat();
  const hasLoc = Boolean(appState.location?.stateCode);
  $('type-address-banner').classList.toggle('hidden', hasLoc);
  $('type-sim-desc').textContent = hasLoc
    ? `Up to ${fmt.totalQuestions} random official questions${appState.only6520 ? ' (65/20 starred pool)' : ''}. Stops early at ${fmt.passingScore} correct (PASS) or ${fmt.maxWrong} incorrect.`
    : `Includes your state & local official questions — enter your U.S. address above to unlock the Official Oral/Typed Simulation.`;
  $('btn-start-type-sim').textContent = hasLoc
    ? 'Start Oral/Typed Simulation'
    : '🔒 Enter Address to Unlock Simulation';
}

function startTypeQuiz(isSim, countChoice) {
  const fmt = getSimFormat();
  const hasLoc = Boolean(appState.location?.stateCode);
  let pool;

  if (isSim) {
    if (!hasLoc) {
      focusAddressInput();
      return;
    }
    pool = getAllResolvedQuestions().filter((q) => (!appState.only6520 || q.is6520) && !q.needsAddress);
    pool = shuffleArray(pool).slice(0, fmt.totalQuestions);
  } else {
    if (!hasLoc && filterCategory === 'local_officials') {
      focusAddressInput();
      return;
    }
    pool = shuffleArray(getFilteredQuestions().filter((q) => !q.needsAddress));
    if (pool.length === 0) {
      if (!hasLoc) {
        focusAddressInput();
      } else {
        alert('No questions match your current filters. Adjust your filters first.');
      }
      return;
    }
    if (countChoice !== 'all') {
      pool = pool.slice(0, Number(countChoice));
    }
  }

  typeSession = {
    isSim,
    fmt,
    questions: pool,
    index: 0,
    correct: 0,
    wrong: 0,
    answeredCurrent: false,
    results: []
  };

  $('type-setup').classList.add('hidden');
  $('type-summary').classList.add('hidden');
  $('type-active').classList.remove('hidden');

  if (isDictationSupported()) {
    $('btn-dictate').classList.remove('hidden');
  }

  renderTypeQuestion();
}

function renderTypeQuestion() {
  if (!typeSession) return;
  stopDictation();

  const q = resolveQuestion(
    typeSession.questions[typeSession.index],
    appState.location,
    officialsData,
    appState.overrides
  );
  typeSession.currentResolved = q;
  typeSession.answeredCurrent = false;

  const total = typeSession.questions.length;
  $('type-mode-badge').textContent = typeSession.isSim
    ? 'Official Oral/Typed Simulation'
    : 'Typing Drill';
  $('type-progress-text').textContent = `Question ${typeSession.index + 1} of ${total}`;
  $('type-correct-count').textContent = String(typeSession.correct);
  $('type-wrong-count').textContent = String(typeSession.wrong);
  $('type-progress-fill').style.width = `${Math.round((typeSession.index / total) * 100)}%`;

  $('type-qnum').textContent = `Question #${q.id}${q.is6520 ? ' ★' : ''}`;
  $('type-question-text').textContent = q.question;

  const req = q.requiredCount || 1;
  $('type-req-hint').textContent =
    req > 1
      ? `Enter ${req} official answers separated by commas (e.g., "Answer 1, Answer 2").`
      : 'Type one official answer and press Enter (or click Check Answer).';

  $('type-hint-banner').classList.add('hidden');
  $('type-feedback-box').classList.add('hidden');
  $('btn-override-correct').classList.add('hidden');

  const input = $('type-answer-input');
  input.value = '';
  input.disabled = false;
  $('btn-check-answer').disabled = false;
  $('btn-skip-type').disabled = false;
  input.focus();

  if (appState.autoSpeak) {
    speakText(q.question);
  }
}

function showTypeHint() {
  if (!typeSession) return;
  const q = typeSession.currentResolved;
  const sample = q.displayAnswers[0] || '';
  const words = sample.replace(/[()]/g, '').trim().split(/\s+/);
  const masked = words
    .map((w) => (w.length <= 2 ? w : w[0] + '•'.repeat(Math.min(5, w.length - 1))))
    .join(' ');
  const banner = $('type-hint-banner');
  banner.textContent = `Hint: Starts like “${masked}” (${q.displayAnswers.length} official answer${q.displayAnswers.length > 1 ? 's' : ''} accepted)`;
  banner.classList.remove('hidden');
}

function submitTypeAnswer(skipped = false) {
  if (!typeSession || typeSession.answeredCurrent) return;
  stopDictation();

  const q = typeSession.currentResolved;
  const raw = $('type-answer-input').value.trim();

  if (!skipped && !raw) {
    $('type-answer-input').focus();
    return;
  }

  typeSession.answeredCurrent = true;
  $('type-answer-input').disabled = true;
  $('btn-check-answer').disabled = true;
  $('btn-skip-type').disabled = true;

  const graded = skipped
    ? {
        isCorrect: false,
        status: 'incorrect',
        message: 'Skipped — review the official USCIS answers below.'
      }
    : gradeTypedAnswer(raw, q);

  if (graded.isCorrect) typeSession.correct += 1;
  else typeSession.wrong += 1;

  recordAnswerStat(appState, graded.isCorrect);
  renderProgressSummary();

  typeSession.results.push({
    q,
    userAnswer: skipped ? '(Skipped)' : raw,
    isCorrect: graded.isCorrect
  });

  $('type-correct-count').textContent = String(typeSession.correct);
  $('type-wrong-count').textContent = String(typeSession.wrong);

  const fb = $('type-feedback-box');
  fb.classList.remove('hidden', 'is-correct', 'is-wrong');
  fb.classList.add(graded.isCorrect ? 'is-correct' : 'is-wrong');
  $('type-feedback-title').textContent = graded.isCorrect
    ? '✓ Correct!'
    : graded.status === 'partial'
      ? '◐ Partially Correct'
      : '✕ Review Official Answer';
  $('type-feedback-msg').textContent = graded.message;
  $('type-official-list').innerHTML = q.displayAnswers
    .map((a) => `<li>${escapeHtml(a)}</li>`)
    .join('');

  // Allow self-override if user typed something that wasn't auto-matched
  $('btn-override-correct').classList.toggle('hidden', graded.isCorrect || skipped);

  const earlyPass = typeSession.isSim && typeSession.correct >= typeSession.fmt.passingScore;
  const earlyFail = typeSession.isSim && typeSession.wrong >= typeSession.fmt.maxWrong;
  const isLast = typeSession.index === typeSession.questions.length - 1;
  $('btn-type-next').textContent =
    earlyPass || earlyFail || isLast ? 'View Results →' : 'Next Question →';
}

function overrideTypeAsCorrect() {
  if (!typeSession || !typeSession.answeredCurrent) return;
  const last = typeSession.results[typeSession.results.length - 1];
  if (!last || last.isCorrect) return;

  last.isCorrect = true;
  typeSession.wrong = Math.max(0, typeSession.wrong - 1);
  typeSession.correct += 1;
  appState.stats.questionsCorrect += 1;
  saveState(appState);
  renderProgressSummary();

  $('type-correct-count').textContent = String(typeSession.correct);
  $('type-wrong-count').textContent = String(typeSession.wrong);

  const fb = $('type-feedback-box');
  fb.classList.remove('is-wrong');
  fb.classList.add('is-correct');
  $('type-feedback-title').textContent = '✓ Marked Correct (Self-Check)';
  $('type-feedback-msg').textContent = 'Counted as correct based on equivalent phrasing.';
  $('btn-override-correct').classList.add('hidden');
}

function advanceTypeQuiz() {
  if (!typeSession) return;
  const earlyPass = typeSession.isSim && typeSession.correct >= typeSession.fmt.passingScore;
  const earlyFail = typeSession.isSim && typeSession.wrong >= typeSession.fmt.maxWrong;
  const isLast = typeSession.index >= typeSession.questions.length - 1;

  if (earlyPass || earlyFail || isLast) {
    appState.stats.quizzesCompleted += 1;
    saveState(appState);
    renderQuizSummary('type', typeSession);
    return;
  }

  typeSession.index += 1;
  renderTypeQuestion();
}

// ==================== Shared Quiz Summary ====================
function renderQuizSummary(kind, session) {
  const activeEl = $(`${kind}-active`);
  const summaryEl = $(`${kind}-summary`);
  activeEl.classList.add('hidden');
  summaryEl.classList.remove('hidden');

  const totalAsked = session.results.length;
  const pct = totalAsked > 0 ? Math.round((session.correct / totalAsked) * 100) : 0;
  const passed = session.isSim
    ? session.correct >= session.fmt.passingScore
    : pct >= 60;

  const missedCount = session.results.filter((r) => !r.isCorrect).length;

  summaryEl.innerHTML = `
    <div class="summary-hero">
      <div class="summary-verdict ${passed ? 'verdict-pass' : 'verdict-fail'}">
        ${session.isSim ? (passed ? '✓ Passed USCIS Simulation' : 'Keep Practicing') : `${pct}% Accuracy`}
      </div>
      <h3 class="summary-score">${session.correct} / ${totalAsked} Correct</h3>
      <p style="color: var(--text-muted); margin: 8px 0 0;">
        ${
          session.isSim
            ? `USCIS requires ${session.fmt.passingScore} correct out of up to ${session.fmt.totalQuestions} questions to pass.`
            : missedCount > 0
              ? `You missed ${missedCount} question${missedCount > 1 ? 's' : ''}. Mark missed ones for review below.`
              : 'Flawless session! Great job.'
        }
      </p>
    </div>

    <div class="summary-review-list">
      ${session.results
        .map(
          (r) => `
        <div class="review-row ${r.isCorrect ? 'hit' : 'missed'}">
          <div style="font-weight:700;margin-bottom:4px">
            ${r.isCorrect ? '✓' : '✕'} #${r.q.id}: ${escapeHtml(r.q.question)}
          </div>
          <div style="color:var(--text-muted)">
            Your answer: <strong>${escapeHtml(r.userAnswer)}</strong>
          </div>
          ${
            !r.isCorrect
              ? `<div style="margin-top:4px">Official answer: <strong>${escapeHtml(r.q.displayAnswers.slice(0, 3).join(' / '))}</strong></div>`
              : ''
          }
        </div>`
        )
        .join('')}
    </div>

    <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
      <button type="button" class="btn btn-primary" id="btn-${kind}-again">Start Another Session</button>
      ${
        missedCount > 0
          ? `<button type="button" class="btn btn-review" id="btn-${kind}-flag-missed">Flag ${missedCount} Missed for Review</button>`
          : ''
      }
    </div>
  `;

  $(`btn-${kind}-again`).addEventListener('click', () => {
    if (kind === 'mc') mcSession = null;
    else typeSession = null;
    summaryEl.classList.add('hidden');
    $(`${kind}-setup`).classList.remove('hidden');
  });

  const flagBtn = $(`btn-${kind}-flag-missed`);
  if (flagBtn) {
    flagBtn.addEventListener('click', () => {
      const prog = getVersionProgress();
      for (const r of session.results) {
        if (!r.isCorrect && !prog.review.includes(r.q.id)) {
          prog.review.push(r.q.id);
          prog.mastered = prog.mastered.filter((id) => id !== r.q.id);
        }
      }
      saveState(appState);
      renderProgressSummary();
      flagBtn.textContent = '✓ Flagged for Review';
      flagBtn.disabled = true;
    });
  }
}

// ==================== Overrides Modal ====================
function openOverridesModal() {
  const ov = appState.overrides;
  $('ov-senators').value = Array.isArray(ov.senators) ? ov.senators.join(', ') : '';
  $('ov-representative').value = ov.representative || '';
  $('ov-governor').value = ov.governor || '';
  $('ov-president').value = ov.president || '';
  $('ov-vp').value = ov.vicePresident || '';
  $('ov-speaker').value = ov.speaker || '';
  $('ov-cj').value = ov.chiefJustice || '';
  $('overrides-modal').classList.remove('hidden');
}

function closeOverridesModal() {
  $('overrides-modal').classList.add('hidden');
}

// ==================== Render All ====================
function renderAll() {
  renderHeaderControls();
  populateCategoryFilter();
  renderLocationPanel();
  renderProgressSummary();
  renderCardsMode();
  renderAllQuestionsMode();
  renderMcSetupDescriptions();
  renderTypeSetupDescriptions();
  oralController?.renderSetup();
}

// ==================== Event Bindings ====================
function bindEvents() {
  // Version switcher
  document.querySelectorAll('.seg-btn[data-version]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ver = btn.dataset.version;
      if (ver === appState.testVersion) return;
      appState.testVersion = ver;
      saveState(appState);
      mcSession = null;
      typeSession = null;
      $('mc-active').classList.add('hidden');
      $('mc-summary').classList.add('hidden');
      $('mc-setup').classList.remove('hidden');
      $('type-active').classList.add('hidden');
      $('type-summary').classList.add('hidden');
      $('type-setup').classList.remove('hidden');
      oralController?.stopSession(true);
      renderAll();
    });
  });

  // 65/20 toggle
  $('btn-toggle-6520').addEventListener('click', () => {
    appState.only6520 = !appState.only6520;
    saveState(appState);
    renderAll();
  });

  $('btn-disable-6520').addEventListener('click', () => {
    appState.only6520 = false;
    saveState(appState);
    renderAll();
  });

  // Delegated "Enter Address" focus buttons across locked cards & setup banners
  document.addEventListener('click', (e) => {
    const focusBtn = e.target.closest('.js-focus-address');
    if (focusBtn) {
      e.stopPropagation();
      focusAddressInput();
    }
  });

  // Theme toggle
  $('btn-theme').addEventListener('click', () => {
    appState.theme = appState.theme === 'dark' ? 'light' : 'dark';
    saveState(appState);
    applyTheme();
  });

  // Address lookup form
  $('address-form').addEventListener('submit', (e) => {
    e.preventDefault();
    handleAddressLookup($('address-input').value);
  });

  document.querySelectorAll('.chip-btn[data-sample]').forEach((chip) => {
    chip.addEventListener('click', () => {
      const sample = chip.dataset.sample;
      $('address-input').value = sample;
      handleAddressLookup(sample);
    });
  });

  $('btn-toggle-location-form').addEventListener('click', () => {
    const isHidden = $('location-form-wrap').classList.contains('hidden');
    renderLocationPanel(isHidden);
    if (isHidden) $('address-input').focus();
  });

  $('btn-toggle-manual').addEventListener('click', () => {
    $('manual-picker').classList.toggle('hidden');
  });

  $('manual-state-select').addEventListener('change', populateManualDistrictSelect);

  $('btn-apply-manual').addEventListener('click', () => {
    const stCode = $('manual-state-select').value;
    const dist = $('manual-district-select').value || '0';
    const st = officialsData.states[stCode];
    if (!st) return;

    appState.location = {
      inputAddress: `${st.name} (Manual)`,
      matchedAddress: `${st.name} — ${dist === '0' ? 'At-Large / Delegate' : `Congressional District ${dist}`}`,
      stateCode: stCode,
      stateName: st.name,
      district: dist,
      districtLabel: dist === '0' ? (st.isDC || st.isTerritory ? 'Delegate' : 'At-Large District') : `District ${dist}`,
      lookupSource: 'manual',
      resolvedAt: new Date().toISOString()
    };
    appState.overrides.senators = null;
    appState.overrides.representative = null;
    appState.overrides.governor = null;
    saveState(appState);

    showAddressFeedback('', 'info');
    renderLocationPanel(false);
    renderCardsMode();
    renderAllQuestionsMode();
    renderMcSetupDescriptions();
    renderTypeSetupDescriptions();
    oralController?.renderSetup();
  });

  // Overrides modal
  $('btn-open-overrides').addEventListener('click', openOverridesModal);
  $('btn-close-overrides').addEventListener('click', closeOverridesModal);
  $('overrides-modal').addEventListener('click', (e) => {
    if (e.target === $('overrides-modal')) closeOverridesModal();
  });

  $('btn-clear-overrides').addEventListener('click', () => {
    appState.overrides = {
      senators: null,
      representative: null,
      governor: null,
      president: null,
      vicePresident: null,
      speaker: null,
      chiefJustice: null
    };
    saveState(appState);
    closeOverridesModal();
    renderLocationPanel();
    renderCardsMode();
    renderAllQuestionsMode();
  });

  $('overrides-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const sensRaw = $('ov-senators').value.trim();
    appState.overrides = {
      senators: sensRaw ? sensRaw.split(',').map((s) => s.trim()).filter(Boolean) : null,
      representative: $('ov-representative').value.trim() || null,
      governor: $('ov-governor').value.trim() || null,
      president: $('ov-president').value.trim() || null,
      vicePresident: $('ov-vp').value.trim() || null,
      speaker: $('ov-speaker').value.trim() || null,
      chiefJustice: $('ov-cj').value.trim() || null
    };
    saveState(appState);
    closeOverridesModal();
    renderLocationPanel();
    renderCardsMode();
    renderAllQuestionsMode();
  });

  // Mode tabs
  document.querySelectorAll('.mode-tab').forEach((tab) => {
    tab.addEventListener('click', () => setActiveMode(tab.dataset.mode));
  });

  // Filters
  $('filter-category').addEventListener('change', (e) => {
    filterCategory = e.target.value;
    deckIndex = 0;
    renderCardsMode();
    renderAllQuestionsMode();
  });

  $('filter-status').addEventListener('change', (e) => {
    filterStatus = e.target.value;
    deckIndex = 0;
    renderCardsMode();
    renderAllQuestionsMode();
  });

  $('filter-search').addEventListener('input', (e) => {
    filterSearch = e.target.value;
    deckIndex = 0;
    renderCardsMode();
    renderAllQuestionsMode();
  });

  $('btn-reset-progress').addEventListener('click', () => {
    if (confirm(`Reset mastered, review, and bookmarked progress for the ${appState.testVersion} test?`)) {
      resetProgress(appState, appState.testVersion);
      renderProgressSummary();
      renderCardsMode();
      renderAllQuestionsMode();
    }
  });

  // All Questions (Study Guide) events
  $('btn-toggle-hide-answers').addEventListener('click', () => {
    hideAllAnswers = !hideAllAnswers;
    renderAllQuestionsMode();
  });

  $('btn-print-guide').addEventListener('click', () => {
    window.print();
  });

  $('all-q-jump-pills').addEventListener('click', (e) => {
    const btn = e.target.closest('.js-jump-section');
    if (!btn) return;
    const target = document.getElementById(btn.dataset.target);
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  $('all-questions-container').addEventListener('click', (e) => {
    const blurred = e.target.closest('.answers-blurred');
    if (blurred) {
      blurred.classList.remove('answers-blurred');
      return;
    }
    const speakBtn = e.target.closest('.study-speak-btn');
    if (speakBtn) {
      const id = Number(speakBtn.dataset.id);
      const q = getAllResolvedQuestions().find((x) => x.id === id);
      if (q) speakText(q.question);
      return;
    }
    const bmBtn = e.target.closest('.study-bm-btn');
    if (bmBtn) {
      toggleProgressFlag(Number(bmBtn.dataset.id), 'bookmarked');
      renderAllQuestionsMode();
      return;
    }
    const mBtn = e.target.closest('.study-master-btn');
    if (mBtn && !mBtn.disabled) {
      toggleProgressFlag(Number(mBtn.dataset.id), 'mastered');
      renderAllQuestionsMode();
    }
  });

  // Card Notes subviews & controls
  $('btn-cards-flip-view').addEventListener('click', () => {
    cardsSubView = 'deck';
    renderCardsMode();
  });

  $('btn-cards-list-view').addEventListener('click', () => {
    cardsSubView = 'list';
    renderCardsMode();
  });

  $('btn-shuffle-cards').addEventListener('click', () => {
    deckOrder = shuffleArray(deckOrder);
    deckIndex = 0;
    renderFlashcard();
  });

  $('btn-autospeak').addEventListener('click', () => {
    appState.autoSpeak = !appState.autoSpeak;
    saveState(appState);
    const btn = $('btn-autospeak');
    btn.setAttribute('aria-pressed', String(appState.autoSpeak));
    btn.textContent = `🔊 Auto-Read: ${appState.autoSpeak ? 'On' : 'Off'}`;
  });

  // Flashcard flip & actions
  $('flashcard').addEventListener('click', (e) => {
    if (e.target.closest('button')) return;
    isCardFlipped = !isCardFlipped;
    $('flashcard').classList.toggle('flipped', isCardFlipped);
  });

  $('fc-speak-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    const q = deckOrder[deckIndex];
    if (q) speakText(q.question);
  });

  $('fc-speak-ans-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    const q = deckOrder[deckIndex];
    if (q && !q.needsAddress) speakText(q.displayAnswers.slice(0, 5).join('. '));
  });

  $('fc-bookmark-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    const q = deckOrder[deckIndex];
    if (!q) return;
    toggleProgressFlag(q.id, 'bookmarked');
    renderFlashcard();
  });

  $('btn-prev-card').addEventListener('click', () => {
    if (deckIndex > 0) {
      deckIndex -= 1;
      renderFlashcard();
    }
  });

  $('btn-next-card').addEventListener('click', () => {
    if (deckIndex < deckOrder.length - 1) {
      deckIndex += 1;
      renderFlashcard();
    }
  });

  $('btn-mark-mastered').addEventListener('click', () => {
    const q = deckOrder[deckIndex];
    if (!q || q.needsAddress) return;
    toggleProgressFlag(q.id, 'mastered');
    if (filterStatus === 'unmastered' || filterStatus === 'review') {
      renderCardsMode();
    } else {
      renderFlashcard();
    }
  });

  $('btn-mark-review').addEventListener('click', () => {
    const q = deckOrder[deckIndex];
    if (!q || q.needsAddress) return;
    toggleProgressFlag(q.id, 'review');
    if (filterStatus === 'mastered') {
      renderCardsMode();
    } else {
      renderFlashcard();
    }
  });

  // Delegated clicks inside All Notes List
  $('all-notes-view').addEventListener('click', (e) => {
    const speakBtn = e.target.closest('.note-speak-btn');
    if (speakBtn) {
      const id = Number(speakBtn.dataset.id);
      const q = deckOrder.find((x) => x.id === id);
      if (q) speakText(q.question);
      return;
    }
    const bmBtn = e.target.closest('.note-bm-btn');
    if (bmBtn) {
      toggleProgressFlag(Number(bmBtn.dataset.id), 'bookmarked');
      renderCardsMode();
      return;
    }
    const mBtn = e.target.closest('.note-master-btn');
    if (mBtn) {
      toggleProgressFlag(Number(mBtn.dataset.id), 'mastered');
      renderCardsMode();
    }
  });

  // Multiple Choice events
  $('btn-start-mc-sim').addEventListener('click', () => startMcQuiz(true));
  document.querySelectorAll('.mc-practice-start').forEach((btn) => {
    btn.addEventListener('click', () => startMcQuiz(false, btn.dataset.count));
  });

  $('mc-options-list').addEventListener('click', (e) => {
    const btn = e.target.closest('.mc-option-btn');
    if (!btn || btn.disabled) return;
    handleMcChoice(Number(btn.dataset.idx));
  });

  $('mc-speak-btn').addEventListener('click', () => {
    if (mcSession?.currentResolved) speakText(mcSession.currentResolved.question);
  });

  $('btn-mc-next').addEventListener('click', advanceMcQuiz);

  $('btn-quit-mc').addEventListener('click', () => {
    mcSession = null;
    $('mc-active').classList.add('hidden');
    $('mc-setup').classList.remove('hidden');
  });

  // Type Your Answer events
  $('btn-start-type-sim').addEventListener('click', () => startTypeQuiz(true));
  document.querySelectorAll('.type-practice-start').forEach((btn) => {
    btn.addEventListener('click', () => startTypeQuiz(false, btn.dataset.count));
  });

  $('type-answer-form').addEventListener('submit', (e) => {
    e.preventDefault();
    submitTypeAnswer(false);
  });

  $('type-answer-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (typeSession?.answeredCurrent) advanceTypeQuiz();
      else submitTypeAnswer(false);
    }
  });

  $('btn-skip-type').addEventListener('click', () => submitTypeAnswer(true));
  $('btn-type-hint').addEventListener('click', showTypeHint);
  $('btn-override-correct').addEventListener('click', overrideTypeAsCorrect);
  $('btn-type-next').addEventListener('click', advanceTypeQuiz);

  $('type-speak-btn').addEventListener('click', () => {
    if (typeSession?.currentResolved) speakText(typeSession.currentResolved.question);
  });

  $('btn-dictate').addEventListener('click', () => {
    const btn = $('btn-dictate');
    if (btn.classList.contains('recording')) {
      stopDictation(true);
      btn.classList.remove('recording');
      return;
    }
    startDictation({
      silenceMs: 2200,
      maxRetriesOnNoSpeech: 1,
      onStart: () => btn.classList.add('recording'),
      onTranscript: (text) => {
        $('type-answer-input').value = text;
      },
      onFinal: (text) => {
        if (text) $('type-answer-input').value = text;
      },
      onEnd: () => btn.classList.remove('recording'),
      onError: () => btn.classList.remove('recording')
    });
  });

  $('btn-quit-type').addEventListener('click', () => {
    stopDictation(false);
    releasePersistentMic();
    typeSession = null;
    $('type-active').classList.add('hidden');
    $('type-setup').classList.remove('hidden');
  });

  // Keyboard shortcuts for Flashcard Deck
  document.addEventListener('keydown', (e) => {
    if (activeMode !== 'cards' || cardsSubView !== 'deck') return;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
    if (!$('overrides-modal').classList.contains('hidden')) return;

    if (e.code === 'Space') {
      e.preventDefault();
      isCardFlipped = !isCardFlipped;
      $('flashcard').classList.toggle('flipped', isCardFlipped);
    } else if (e.key === 'ArrowRight') {
      if (deckIndex < deckOrder.length - 1) {
        deckIndex += 1;
        renderFlashcard();
      }
    } else if (e.key === 'ArrowLeft') {
      if (deckIndex > 0) {
        deckIndex -= 1;
        renderFlashcard();
      }
    } else if (e.key.toLowerCase() === 'm') {
      $('btn-mark-mastered').click();
    } else if (e.key.toLowerCase() === 'r') {
      $('btn-mark-review').click();
    } else if (e.key.toLowerCase() === 'a') {
      $('fc-speak-btn').click();
    } else if (e.key.toLowerCase() === 'b') {
      $('fc-bookmark-btn').click();
    }
  });
}

init();
