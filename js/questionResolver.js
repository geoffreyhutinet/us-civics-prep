/**
 * Resolves dynamic USCIS civics questions into personalized official answers,
 * accepted answer aliases (for Type-Your-Answer mode), and realistic distractors
 * (for Multiple Choice mode).
 */

import { getResolvedOfficials } from './addressLookup.js';

function shuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function uniqueNames(list, excludeSet) {
  const seen = new Set([...excludeSet].map((s) => s.toLowerCase()));
  const out = [];
  for (const item of list) {
    if (!item) continue;
    const key = item.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

/**
 * Returns a resolved copy of a question object:
 * - displayAnswers: string[] shown on flashcards & review screens
 * - acceptedAnswers: string[] used by Type-Your-Answer grader
 * - isPersonalized: boolean (true if tailored to user's address or live federal official)
 * - needsAddress: boolean (true if location-dependent and user hasn't set address yet)
 * - note: optional helpful context note
 */
export function resolveQuestion(question, location, officialsData, overrides = {}) {
  const profile = getResolvedOfficials(location, officialsData, overrides);
  const type = question.dynamicType;

  if (!type) {
    return {
      ...question,
      displayAnswers: question.answers,
      acceptedAnswers: question.answers,
      isPersonalized: false,
      needsAddress: false,
      note: null
    };
  }

  const fed = profile.federal;
  const loc = profile.local;

  // Federal dynamic questions (always resolved!)
  if (type === 'president') {
    return {
      ...question,
      displayAnswers: [fed.president.name],
      acceptedAnswers: fed.president.accepted,
      isPersonalized: true,
      needsAddress: false,
      note: 'Current U.S. President (verify at uscis.gov/citizenship/testupdates before your interview).'
    };
  }
  if (type === 'vice_president') {
    return {
      ...question,
      displayAnswers: [fed.vicePresident.name],
      acceptedAnswers: fed.vicePresident.accepted,
      isPersonalized: true,
      needsAddress: false,
      note: 'Current U.S. Vice President.'
    };
  }
  if (type === 'speaker') {
    return {
      ...question,
      displayAnswers: [fed.speaker.name],
      acceptedAnswers: fed.speaker.accepted,
      isPersonalized: true,
      needsAddress: false,
      note: 'Current Speaker of the House of Representatives.'
    };
  }
  if (type === 'chief_justice') {
    return {
      ...question,
      displayAnswers: [fed.chiefJustice.name],
      acceptedAnswers: fed.chiefJustice.accepted,
      isPersonalized: true,
      needsAddress: false,
      note: 'Current Chief Justice of the United States.'
    };
  }
  if (type === 'president_party') {
    return {
      ...question,
      displayAnswers: [fed.president.party],
      acceptedAnswers: [fed.president.party, 'Republican', 'GOP'],
      isPersonalized: true,
      needsAddress: false,
      note: 'Political party of the current President.'
    };
  }
  if (type === 'scotus_count') {
    return {
      ...question,
      displayAnswers: [fed.scotusCount.display],
      acceptedAnswers: fed.scotusCount.accepted,
      isPersonalized: true,
      needsAddress: false,
      note: 'Current number of Supreme Court justices.'
    };
  }

  // Location-dependent questions!
  if (!profile.hasLocation || !loc) {
    return {
      ...question,
      displayAnswers: question.answers,
      acceptedAnswers: question.answers,
      isPersonalized: false,
      needsAddress: true,
      note: 'Enter your U.S. address above to automatically see your personalized official answer.'
    };
  }

  if (type === 'state_capital') {
    if (loc.isDC) {
      return {
        ...question,
        displayAnswers: ['D.C. is not a state and does not have a capital.'],
        acceptedAnswers: [
          'D.C. is not a state and does not have a capital',
          'DC is not a state',
          'does not have a capital',
          'no capital',
          'not a state'
        ],
        isPersonalized: true,
        needsAddress: false,
        note: 'Per USCIS rules for District of Columbia residents.'
      };
    }
    return {
      ...question,
      displayAnswers: [loc.capital],
      acceptedAnswers: [loc.capital],
      isPersonalized: true,
      needsAddress: false,
      note: `Capital of ${loc.stateName}.`
    };
  }

  if (type === 'governor') {
    if (loc.isDC) {
      return {
        ...question,
        displayAnswers: ['D.C. does not have a governor.'],
        acceptedAnswers: [
          'D.C. does not have a governor',
          'DC does not have a governor',
          'does not have a governor',
          'no governor',
          'none'
        ],
        isPersonalized: true,
        needsAddress: false,
        note: 'Per USCIS rules for District of Columbia residents.'
      };
    }
    const last = loc.governor ? loc.governor.split(' ').pop() : '';
    return {
      ...question,
      displayAnswers: [loc.governor],
      acceptedAnswers: [loc.governor, last].filter(Boolean),
      isPersonalized: true,
      needsAddress: false,
      note: `Governor of ${loc.stateName}.`
    };
  }

  if (type === 'senator') {
    if (loc.isDC || loc.isTerritory || loc.senators.length === 0) {
      return {
        ...question,
        displayAnswers: [`${loc.stateName} has no U.S. Senators.`],
        acceptedAnswers: [
          `${loc.stateName} has no U.S. Senators`,
          'has no U.S. Senators',
          'no senators',
          'no U.S. senators',
          'none'
        ],
        isPersonalized: true,
        needsAddress: false,
        note: `Per USCIS rules for residents of ${loc.stateName}.`
      };
    }
    const names = loc.senators.map((s) => s.name);
    const aliases = [];
    for (const s of loc.senators) {
      aliases.push(s.name);
      if (s.last) aliases.push(s.last);
    }
    return {
      ...question,
      displayAnswers: names,
      acceptedAnswers: aliases,
      isPersonalized: true,
      needsAddress: false,
      note: `U.S. Senators for ${loc.stateName} (you only need to name one).`
    };
  }

  if (type === 'representative') {
    if (!loc.representative) {
      return {
        ...question,
        displayAnswers: [
          `Seat currently vacant or pending update for ${loc.stateName} (${loc.districtLabel}). Check house.gov or override in your Civic Profile.`
        ],
        acceptedAnswers: ['vacant'],
        isPersonalized: true,
        needsAddress: false,
        note: `District: ${loc.stateCode}-${loc.district}. You can set a custom override in your Civic Profile if needed.`
      };
    }
    const rep = loc.representative;
    const display = [rep.name];
    const accepted = [rep.name, rep.last].filter(Boolean);
    if (loc.isDC || loc.isTerritory) {
      display.push(`${loc.stateName} has no voting representatives in Congress`);
      accepted.push(
        'no voting representatives',
        'no voting representative',
        'no representatives'
      );
    }
    return {
      ...question,
      displayAnswers: display,
      acceptedAnswers: accepted,
      isPersonalized: true,
      needsAddress: false,
      note: `${rep.role} for ${loc.stateName} (${loc.districtLabel}).`
    };
  }

  return {
    ...question,
    displayAnswers: question.answers,
    acceptedAnswers: question.answers,
    isPersonalized: false,
    needsAddress: false,
    note: null
  };
}

/**
 * Generates 4 multiple-choice options (1 correct + 3 plausible distractors) for any resolved question.
 */
export function buildMultipleChoiceOptions(resolvedQ, location, officialsData, overrides = {}) {
  const type = resolvedQ.dynamicType;
  const profile = getResolvedOfficials(location, officialsData, overrides);
  const allStates = Object.values(officialsData.states || {});

  // Helper to build a single correct label for multi-answer questions (e.g., "Name two...")
  let correctLabel = '';
  if (resolvedQ.requiredCount > 1 && resolvedQ.displayAnswers.length >= resolvedQ.requiredCount) {
    const picked = shuffle(resolvedQ.displayAnswers).slice(0, resolvedQ.requiredCount);
    if (picked.length === 2) {
      correctLabel = `${picked[0]} and ${picked[1]}`;
    } else {
      correctLabel = `${picked.slice(0, -1).join(', ')}, and ${picked[picked.length - 1]}`;
    }
  } else {
    // Pick one valid official answer to display as the correct choice
    correctLabel = resolvedQ.displayAnswers[0];
  }

  let distractorPool = [...(resolvedQ.distractors || [])];

  // Dynamic distractors from real officials & capitals!
  if (type === 'state_capital' && profile.hasLocation) {
    const capitals = allStates
      .filter((s) => s.capital && s.code !== profile.local.stateCode)
      .map((s) => s.capital);
    distractorPool = shuffle(uniqueNames(capitals, [correctLabel])).slice(0, 6);
  } else if (type === 'governor' && profile.hasLocation) {
    const govs = allStates
      .filter((s) => s.governor && s.code !== profile.local.stateCode)
      .map((s) => s.governor);
    distractorPool = shuffle(uniqueNames(govs, [correctLabel])).slice(0, 6);
  } else if (type === 'senator' && profile.hasLocation) {
    const exclude = new Set(resolvedQ.displayAnswers);
    const otherSens = [];
    for (const s of allStates) {
      if (s.code === profile.local.stateCode) continue;
      for (const sen of s.senators || []) {
        otherSens.push(sen.name);
      }
    }
    distractorPool = shuffle(uniqueNames(otherSens, exclude)).slice(0, 6);
  } else if (type === 'representative' && profile.hasLocation) {
    const exclude = new Set(resolvedQ.displayAnswers);
    // Prefer other reps from the same state first, then other states!
    const sameState = Object.values(
      officialsData.states[profile.local.stateCode]?.representatives || {}
    ).map((r) => r.name);
    const otherState = [];
    for (const s of allStates) {
      if (s.code === profile.local.stateCode) continue;
      for (const r of Object.values(s.representatives || {})) {
        otherState.push(r.name);
      }
    }
    const candidates = [
      ...shuffle(uniqueNames(sameState, exclude)).slice(0, 3),
      ...shuffle(uniqueNames(otherState, exclude)).slice(0, 6)
    ];
    distractorPool = uniqueNames(candidates, exclude).slice(0, 6);
  } else if (resolvedQ.needsAddress) {
    distractorPool = [
      'Washington, D.C. (Federal Representative)',
      'The Vice President of the United States',
      'The Chief Justice of the Supreme Court'
    ];
  } else {
    // Filter out any distractor that accidentally matches the current federal official
    const exclude = new Set([
      ...resolvedQ.displayAnswers,
      ...(resolvedQ.acceptedAnswers || [])
    ]);
    distractorPool = uniqueNames(distractorPool, exclude);
  }

  const chosenDistractors = shuffle(distractorPool).slice(0, 3);
  const options = shuffle([
    { label: correctLabel, isCorrect: true },
    ...chosenDistractors.map((label) => ({ label, isCorrect: false }))
  ]);

  return options;
}
