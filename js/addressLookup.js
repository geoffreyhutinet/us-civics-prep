/**
 * Zero-API-key U.S. address -> State + Congressional District + Current Officials resolver.
 *
 * Strategy:
 * 1. US Census Bureau Geocoder API via JSONP (onelineaddress) — exact TIGER/Line match, free, no key.
 * 2. Fallback: OpenStreetMap Nominatim (native CORS) -> US Census Bureau Geocoder JSONP (coordinates)
 *    for informal addresses, landmarks, city/state, or ZIP-only input.
 * 3. Live Congress refresh from unitedstates.github.io/congress-legislators/legislators-current.json
 *    (native CORS on GitHub Pages) layered onto bundled data/officials.json so members stay up-to-date.
 */

import { loadCachedLiveCongress, saveCachedLiveCongress } from './storage.js';

const CENSUS_ONELINE_URL =
  'https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress';
const CENSUS_COORDS_URL =
  'https://geocoding.geo.census.gov/geocoder/geographies/coordinates';
const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';
const LIVE_LEGISLATORS_URL =
  'https://unitedstates.github.io/congress-legislators/legislators-current.json';

let jsonpCounter = 0;

/**
 * Lightweight JSONP helper with automatic script cleanup and timeout.
 */
function fetchJsonp(baseUrl, params, timeoutMs = 12000) {
  return new Promise((resolve, reject) => {
    const cbName = `__civicpath_jsonp_${Date.now()}_${++jsonpCounter}`;
    const script = document.createElement('script');
    let settled = false;

    const cleanup = () => {
      if (script.parentNode) script.parentNode.removeChild(script);
      try {
        delete window[cbName];
      } catch {
        window[cbName] = undefined;
      }
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Location lookup timed out. Please try again or pick your state manually.'));
    }, timeoutMs);

    window[cbName] = (data) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      resolve(data);
    };

    script.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      reject(new Error('Unable to reach the U.S. Census Geocoder. Check your internet connection or select your state manually.'));
    };

    const query = new URLSearchParams({
      ...params,
      format: 'jsonp',
      callback: cbName
    });
    script.src = `${baseUrl}?${query.toString()}`;
    script.async = true;
    document.head.appendChild(script);
  });
}

/**
 * Normalize Census district codes ("00", "98", "99", "AL", "06") into our key ("0" or "6").
 */
export function normalizeDistrictCode(raw) {
  if (raw === null || raw === undefined) return '0';
  const s = String(raw).trim().toUpperCase();
  if (!s || s === '00' || s === '0' || s === '98' || s === '99' || s === 'AL' || s === 'ZZ') {
    return '0';
  }
  const n = parseInt(s, 10);
  if (Number.isNaN(n) || n === 0 || n >= 98) return '0';
  return String(n);
}

/**
 * Extract state code & congressional district from a Census geographies object.
 */
function extractFromGeographies(geographies) {
  if (!geographies) return null;
  const statesArr = geographies['States'] || [];
  const stateObj = statesArr[0];
  if (!stateObj || !stateObj.STUSAB) return null;

  const cdKey = Object.keys(geographies).find((k) =>
    /congressional districts/i.test(k)
  );
  const cdArr = cdKey ? geographies[cdKey] : [];
  const cdObj = cdArr[0] || null;

  const rawDistrict =
    cdObj?.BASENAME ??
    cdObj?.CD120 ??
    cdObj?.CD119 ??
    cdObj?.CD118 ??
    '0';
  const district = normalizeDistrictCode(rawDistrict);

  return {
    stateCode: stateObj.STUSAB.toUpperCase(),
    stateName: stateObj.NAME,
    district,
    districtLabel:
      district === '0'
        ? 'At-Large / Non-Voting Delegate'
        : `District ${district}`
  };
}

/**
 * Step 1: Query US Census Geocoder directly by street address.
 */
async function lookupViaCensusAddress(address) {
  const data = await fetchJsonp(CENSUS_ONELINE_URL, {
    address: address.trim(),
    benchmark: 'Public_AR_Current',
    vintage: 'Current_Current'
  });

  const matches = data?.result?.addressMatches;
  if (!matches || matches.length === 0) return null;

  const best = matches[0];
  const parsed = extractFromGeographies(best.geographies);
  if (!parsed) return null;

  return {
    inputAddress: address.trim(),
    matchedAddress: best.matchedAddress || address.trim(),
    ...parsed,
    lookupSource: 'census',
    resolvedAt: new Date().toISOString()
  };
}

/**
 * Step 2: Geocode via Nominatim (supports ZIP codes, landmarks, partial addresses)
 * then query Census Geocoder by coordinates to get exact Congressional District.
 */
async function lookupViaNominatimThenCensus(address) {
  const params = new URLSearchParams({
    q: address.trim(),
    format: 'jsonv2',
    countrycodes: 'us,pr,gu,vi,as,mp',
    addressdetails: '1',
    limit: '1'
  });

  const res = await fetch(`${NOMINATIM_URL}?${params.toString()}`, {
    headers: { Accept: 'application/json' }
  });
  if (!res.ok) return null;
  const results = await res.json();
  if (!Array.isArray(results) || results.length === 0) return null;

  const place = results[0];
  const lon = place.lon;
  const lat = place.lat;

  const censusData = await fetchJsonp(CENSUS_COORDS_URL, {
    x: lon,
    y: lat,
    benchmark: 'Public_AR_Current',
    vintage: 'Current_Current'
  });

  const parsed = extractFromGeographies(censusData?.result?.geographies);
  if (!parsed) return null;

  return {
    inputAddress: address.trim(),
    matchedAddress: place.display_name || address.trim(),
    ...parsed,
    lookupSource: 'nominatim+census',
    resolvedAt: new Date().toISOString()
  };
}

/**
 * Public entry point: Resolve any US street address (or ZIP/city) to State + Congressional District.
 */
export async function resolveAddress(address, officialsData) {
  const cleaned = (address || '').trim();
  if (!cleaned || cleaned.length < 3) {
    throw new Error('Please enter a U.S. street address, city & state, or ZIP code.');
  }

  // Try Census direct street address first (most accurate for exact district boundaries)
  let result = null;
  try {
    result = await lookupViaCensusAddress(cleaned);
  } catch {
    // Fall through to Nominatim + Census coordinates
  }

  if (!result) {
    try {
      result = await lookupViaNominatimThenCensus(cleaned);
    } catch {
      // Handled below
    }
  }

  if (!result) {
    throw new Error(
      'We couldn’t pinpoint that address. Try including street, city, state, and ZIP (e.g., "1600 Amphitheatre Pkwy, Mountain View, CA 94043"), or choose your state and district manually.'
    );
  }

  // Ensure the district exists in our state's data (normalize at-large states to "0")
  const stateData = officialsData?.states?.[result.stateCode];
  if (stateData) {
    const repKeys = Object.keys(stateData.representatives || {});
    if (repKeys.length === 1 && repKeys[0] === '0') {
      result.district = '0';
      result.districtLabel = stateData.isDC
        ? 'Washington, D.C. (Delegate)'
        : stateData.isTerritory
          ? `${stateData.name} (Delegate)`
          : 'At-Large District';
    }
  }

  return result;
}

/**
 * Merge live Congress data (from unitedstates.github.io) into our bundled officials.json
 * so newly sworn-in Senators and Representatives update automatically without redeployment.
 */
export async function mergeLiveCongressData(baseOfficials) {
  const applyLegislators = (legs) => {
    if (!Array.isArray(legs) || legs.length < 400) return baseOfficials;
    const cloned = JSON.parse(JSON.stringify(baseOfficials));

    // Reset senators & reps before populating fresh terms
    for (const st of Object.values(cloned.states)) {
      st.senators = [];
      st.representatives = {};
    }

    for (const leg of legs) {
      const terms = leg.terms;
      if (!Array.isArray(terms) || terms.length === 0) continue;
      const latest = terms[terms.length - 1];
      const st = cloned.states[latest.state];
      if (!st) continue;

      const fullName =
        leg.name?.official_full ||
        `${leg.name?.first || ''} ${leg.name?.last || ''}`.trim();
      if (!fullName) continue;

      if (latest.type === 'sen') {
        st.senators.push({
          name: fullName,
          last: leg.name?.last || fullName.split(' ').pop(),
          party: latest.party || ''
        });
      } else if (latest.type === 'rep') {
        const distKey = normalizeDistrictCode(latest.district);
        const role =
          st.isDC || st.isTerritory
            ? latest.state === 'PR'
              ? 'Resident Commissioner'
              : 'Delegate'
            : 'Representative';
        st.representatives[distKey] = {
          name: fullName,
          last: leg.name?.last || fullName.split(' ').pop(),
          party: latest.party || '',
          role
        };
      }
    }

    cloned.liveSynced = true;
    return cloned;
  };

  // Check 24h localStorage cache first
  const cached = loadCachedLiveCongress();
  if (cached) {
    return applyLegislators(cached);
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    const res = await fetch(LIVE_LEGISLATORS_URL, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return baseOfficials;
    const legs = await res.json();
    // Save slimmed payload to cache
    const slim = legs.map((l) => ({
      name: {
        first: l.name?.first,
        last: l.name?.last,
        official_full: l.name?.official_full
      },
      terms: l.terms?.length ? [l.terms[l.terms.length - 1]] : []
    }));
    saveCachedLiveCongress(slim);
    return applyLegislators(slim);
  } catch {
    return baseOfficials;
  }
}

/**
 * Helper to build a user's resolved civic profile from location + officialsData + optional overrides.
 */
export function getResolvedOfficials(location, officialsData, overrides = {}) {
  const fed = officialsData.federal;
  const president = overrides.president || fed.president.name;
  const vicePresident = overrides.vicePresident || fed.vicePresident.name;
  const speaker = overrides.speaker || fed.speaker.name;
  const chiefJustice = overrides.chiefJustice || fed.chiefJustice.name;

  const baseFederal = {
    president: {
      name: president,
      accepted: overrides.president
        ? [overrides.president, overrides.president.split(' ').pop()]
        : fed.president.accepted,
      party: fed.president.party
    },
    vicePresident: {
      name: vicePresident,
      accepted: overrides.vicePresident
        ? [overrides.vicePresident, overrides.vicePresident.split(' ').pop()]
        : fed.vicePresident.accepted
    },
    speaker: {
      name: speaker,
      accepted: overrides.speaker
        ? [overrides.speaker, overrides.speaker.split(' ').pop()]
        : fed.speaker.accepted
    },
    chiefJustice: {
      name: chiefJustice,
      accepted: overrides.chiefJustice
        ? [overrides.chiefJustice, overrides.chiefJustice.split(' ').pop()]
        : fed.chiefJustice.accepted
    },
    scotusCount: fed.scotusCount
  };

  if (!location || !location.stateCode || !officialsData.states[location.stateCode]) {
    return {
      hasLocation: false,
      federal: baseFederal,
      local: null
    };
  }

  const st = officialsData.states[location.stateCode];
  const distKey = normalizeDistrictCode(location.district);
  let repObj = st.representatives?.[distKey] || null;
  if (!repObj && st.representatives?.['0']) {
    repObj = st.representatives['0'];
  }

  const senators =
    Array.isArray(overrides.senators) && overrides.senators.length > 0
      ? overrides.senators.map((n) => ({
          name: n,
          last: n.split(' ').pop(),
          party: ''
        }))
      : st.senators || [];

  const representative = overrides.representative
    ? {
        name: overrides.representative,
        last: overrides.representative.split(' ').pop(),
        party: '',
        role: repObj?.role || 'Representative'
      }
    : repObj;

  const governor = overrides.governor
    ? overrides.governor
    : st.governor;

  return {
    hasLocation: true,
    federal: baseFederal,
    local: {
      stateCode: st.code,
      stateName: st.name,
      district: distKey,
      districtLabel: location.districtLabel || (distKey === '0' ? 'At-Large' : `District ${distKey}`),
      capital: st.capital,
      governor,
      governorParty: st.governorParty,
      senators,
      representative,
      isDC: !!st.isDC,
      isTerritory: !!st.isTerritory
    }
  };
}
