# CivicPath — U.S. Citizenship Civics Test Prep

👉 **[Open the Live App on GitHub Pages](https://geoffreyhutinet.github.io/us-civics-prep/)**

A free, zero-API-key, open-source web app to help naturalization applicants prepare for the **U.S. Citizenship Civics, Reading, and Writing Tests** — directly from GitHub Pages.

## Features

- **Both Official USCIS Test Versions**
  - **2025 Version (128 Questions)** — for Form N-400 filed on or after October 20, 2025 (need 12/20 to pass).
  - **2008 Version (100 Questions)** — for Form N-400 filed before October 20, 2025 (need 6/10 to pass).
  - **65/20 Exemption Filter (`★`)** — isolate the 20 starred questions for applicants age 65+ with 20+ years as a lawful permanent resident.
- **Just Enter Your Address — Works Automatically**
  - Uses the free **U.S. Census Bureau Geocoder API** (with OpenStreetMap Nominatim fallback) directly in the browser — **no API keys, no backend, no account required**.
  - Automatically populates your **State Capital**, **State Governor**, **U.S. Senators**, and **U.S. Representative** (plus DC/territory rules!) across all study modes.
  - Live-syncs current members of Congress from [`unitedstates/congress-legislators`](https://github.com/unitedstates/congress-legislators) with an offline bundled snapshot fallback and manual override support.
- **Seven Study & Exam Modes**
  1. **All Questions (Study Guide)**: Every official question grouped by USCIS section with instant search, section jump pills, Hide/Show Answers self-testing, audio playback, and a clean print view.
  2. **Card Notes**: Interactive 3D flashcards (with audio read-aloud, keyboard shortcuts, shuffle, mastery/review/bookmark tracking) plus an All Notes grid view.
  3. **Multiple Choice**: Custom filtered quizzes plus an **Official USCIS Simulation** with authentic early-stop pass/fail logic and clean, parenthesis-free distractors.
  4. **Type Your Answer**: Active recall practice with optional voice dictation, smart USCIS answer grading (synonyms, optional parentheticals, number words, multi-answer verification, typo tolerance), hints, and self-check override.
  5. **Oral Interview (Voice Replica)**: Realistic two-way voice simulation of the USCIS naturalization interview — the officer speaks questions aloud, listens to your spoken answers via microphone, supports saying "repeat", offers a Listen-Only mode, and applies official pass/fail thresholds.
  6. **English Reading Test**: Official USCIS 1-of-3 tablet reading simulator and 40-sentence drill with live microphone word-by-word checking, example audio, and the clickable official USCIS Reading Vocabulary list.
  7. **English Writing Test**: Official USCIS 1-of-3 dictation exam and 36-sentence drill with natural & slow officer dictation, authentic USCIS writing grading & word-by-word diff, and the clickable official USCIS Writing Vocabulary list.

## Privacy

All study progress, bookmarks, and your saved address stay strictly in your browser (`localStorage`). When you look up an address, it is queried directly against the U.S. Census Bureau Geocoder (and OpenStreetMap Nominatim if needed) solely to determine your state and congressional district.

## Running Locally

Because CivicPath is a zero-build ES Modules static web app, any local static server works:

```bash
python -m http.server 8080
```

Then open `http://localhost:8080`.

## Official USCIS Verification

Questions and official answers are sourced verbatim from USCIS publications **M-1778 (09/25)** (2025 test) and **100q (rev. 01/19)** (2008 test). Always verify current political officeholders before your naturalization interview at [uscis.gov/citizenship/testupdates](https://www.uscis.gov/citizenship/testupdates).
