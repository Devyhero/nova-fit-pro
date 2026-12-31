# 🗺️ NovaFit Pro (fitmacro-web) - Codebase Map & Architecture Reference

> **Purpose**: Single source of truth for code positions, state structure, and functions. **Saves 80–90% of tokens** by allowing instant targeted lookups without scanning large source files.

---

## 📂 1. File Directory Map

| File | Approximate Size | Responsibility |
|---|---|---|
| `public/index.html` | ~448 KB (5,779 lines) | User interface, section accordions, all modal templates, SW bootstrap |
| `public/app.js` | ~187 KB (3,368 lines) | Core business logic, authoritative meal sanitizer (`sanitizeMealLogItem`), macro calculation, meals logging, modals |
| `public/period-tracker.js` | ~35 KB (901 lines) | Smart Menstrual & Hormone Cycle Tracker: 4-phase analysis, triple-channel alert engine (Bell, Web Push & MeowNova), daily flow/symptom logger |
| `public/web-push.js` | ~13 KB (313 lines) | Web push notifications permission, FCM integration, actionable deep-link handlers (`handleNotificationDeepLink`, `consumePushDeepLinkFromUrl`), status UI & watch tests |
| `public/water-tracker.js` | ~8 KB (165 lines) | Water intake calculator, targets, clickable glass icons, progress bar & hydration advice |
| `public/body-tracker.js` | ~30 KB (606 lines) | Body weight tracking, workout logging, burned cal deduction & 7-day weekly analytics chart |
| `public/coach-engine.js` | ~24 KB (405 lines) | Smart Coach recommendations, remaining macro heuristics, Gemini AI analysis & food cards |
| `public/sound-effects.js` | ~8 KB (171 lines) | Procedural Web Audio synthesizer, sound effects (pop, water, celebrate, nudge, delete), mute/unmute state & buttons |
| `public/daily-report.js` | ~12 KB (266 lines) | Daily nutrition & deficit report modal, release changelog modal, PWA update prompt & version badges |
| `public/data-backup.js` | ~7 KB (158 lines) | JSON data backup export, backup file restore, factory reset & PWA install prompts |
| `public/quick-add.js` | ~10 KB (243 lines) | Apple-grade smooth animated modal controller, profile drawer, onboarding prompt (auto-prompts App Tour on new version) & quick meal logger |
| `public/health-nav.js` | ~24 KB (691 lines) | Health-First Remaining Calories Hero, 7-Day Date Strip, Native Mobile Multi-Tab Bottom Nav, Quick Log Action Sheet, 7-Day Moving Average Weight Trend, Daily Sleep/Energy Check-in, Balance Score & always-visible WHO Sugar/Sodium Guardrail progress bars |
| `public/pet-companion.js` | ~56 KB (1,423 lines) | Fitness Pet Companion: 3 elemental species (Sparky, Rocky, Dewy), 5 stages evolution, TCG collectible rarity frames, mythic holographic foil effects, mystery silhouette cards, active days tracking, Admin Sandbox Engine & 1-click fresh reset |
| `public/meal-combos.js` | ~35 KB (678 lines) | Meal combos (sets), yesterday copying & visual portion editor modal (uses `sanitizeMealLogItem`) |
| `public/living-companion.js` | ~55 KB (959 lines) | Living companion empathy nudges, LRU speech diversity, milestone celebration confetti with auto-dismiss on revoked targets, quotes & timers |
| `public/mascot-companion.js` | ~50 KB (1,239 lines) | MeowNova avocado cat mascot, 5-mood sprite engine, LRU speech diversity, quick action hub & AI health coach |
| `public/prestige-wardrobe.js` | ~48 KB (888 lines) | Prestige avatar frames, anti-cheat streak engine, app tour guide (11 slides including Pet Companion, Period Tracker, Health-First UX, WHO Sugar/Sodium & Smart Nutrition Push) & profile customizer |
| `public/share-card.js` | ~30 KB (612 lines) | High-resolution 1080x1420 HTML5 Canvas daily summary share card generator |
| `public/fasting-engine.js` | ~20 KB (431 lines) | Intermittent Fasting (IF) timer engine, progress rings, stage notifications |
| `public/meal-combos.js` | ~30 KB (618 lines) | Meal combos (sets), copy meal from yesterday, visual ingredient portion editor |
| `public/supplements.js` | ~15 KB (319 lines) | Daily vitamin & supplement checklist, custom supplement modal, restore defaults |
| `public/food-db.js` | ~50 KB | 280+ food items database, categories, `DEFAULT_SUPPLEMENTS`, meal presets |
| `public/health-tips.js` | ~88 KB | Daily health tips engine (65+ items), randomized rotator |
| `public/health-tips.json`| ~75 KB | Raw health and nutrition tips dataset for offline/PWA cache |
| `public/ai-snap.js`     | ~97 KB | AI Vision food scanning (Gemini Flash Vision) & multi-modal intake |
| `public/nutrition-scanner.js` | ~16 KB | 7-Eleven Barcode DB & AI Nutrition Facts Label Scanner OCR |
| `public/firebase-sync.js`| ~56 KB | Realtime Firestore sync (`users/{uid}`), Google Auth, offline state |
| `public/mascot-companion.js` | ~55 KB | Nova mascot companion engine, 3 roles, 5-mood sprite state, 4-tier token guard |
| `public/admin.html` | ~260 KB | Admin dashboard with 6 management tabs |
| `public/admin.js` | ~188 KB | Admin auth, user inspection, DAU/Peak metrics, push messaging, audit logs |
| `public/sw.js` | ~7 KB | PWA Service Worker, precaching, cache-busting, skipWaiting lifecycle |
| `public/version.json` | ~2 KB | App version manifest for PWA update checks |
| `scripts/test-preflight.js` | ~10 KB | Syntax checker (including `functions/*.js`), HTML tag balance, asset verification, version alignment |
| `scripts/test-smart-push-engine.js` | ~11 KB | Unit test suite + `--dry-run-live` Firestore preview for Phase 1 smart personalized push engine |
| `scripts/test-browser-cdp.js`| ~220 KB | 64 automated browser E2E tests via Chrome DevTools Protocol |
| `functions/smart-push-engine.js` | ~22 KB | Pure CommonJS per-user nutrition context push engine (smart skip, WHO sugar/sodium, IF, period, supplements, streak, Thai menu matching, LRU, daily cap, deep-links) |
| `functions/index.js` | ~22 KB | Cloud Functions v2 push scheduler & broadcast endpoint powered by `smart-push-engine.js` |
| `firestore.rules` | ~3.7 KB | Firestore security rules (role-based user vs admin permissions) |
| `GEMINI.md` | ~8.5 KB | Core AI workflow rules, 2-device sync standards, release protocols |

---

## 🧠 2. State Architecture (`state` in `public/app.js`)

Persisted in `localStorage.getItem('fitmacro_pro_v4_state')` and synchronized to Firestore `users/{uid}`:

```javascript
state = {
    version: '5.9.44',                 // Current semantic version
    theme: 'dark' | 'light',           // App theme
    selectedDate: 'YYYY-MM-DD',        // Active viewing date (resets to today on boot)
    lastActiveDate: 'YYYY-MM-DD',      // Last recorded activity date
    activeMeal: 'breakfast' | 'lunch' | 'dinner' | 'snack', // Currently active meal slot
    selectedPortion: 1,                // Active food portion multiplier
    selectedCategory: 'all',           // Active category in food database explorer
    searchQuery: '',                   // Food search query string
    profileConfigured: true | false,   // Whether user has completed profile setup
    profile: {
        gender, age, height, weight, activity, goal,
        formula, customTdee, customP, customC, customF,
        smartProteinCap: true          // Clinical protein ceiling (1.6 - 2.2 g/kg)
    },
    logsByDate: {                      // Daily meal logs
        "YYYY-MM-DD": [ { name, p, c, f, cal, sugar, sodium, baseSugar, baseSodium, portion, meal, servingSize, timestamp } ]
    },
    supplementList: [                  // Full CRUD supplements & vitamins
        { id, name, time, icon, isCustom }
    ],
    supplementsByDate: {               // Supplement checkboxes per date
        "YYYY-MM-DD": { "supp_id": true }
    },
    periodTracker: {                   // Female menstrual cycle tracking
        cycleLength: 28, periodDuration: 5, lastPeriodStart: 'YYYY-MM-DD'
    },
    periodByDate: {                    // Daily period, flow level, symptoms & notes
        "YYYY-MM-DD": { isPeriod: true, flow: 'medium', symptoms: ['cramps'], notes: '' }
    },
    waterByDate: { "YYYY-MM-DD": 2500 }, // Water intake in ml
    weightsByDate: { "YYYY-MM-DD": 70 }, // Body weight tracking in kg
    workoutsByDate: {                  // Workouts logged per date
        "YYYY-MM-DD": [ { name, duration, calBurned, timestamp } ]
    },
    dayTypeByDate: { "YYYY-MM-DD": 'training' | 'rest' },
    fasting: {                         // Intermittent Fasting engine
        isFasting: false,
        plan: '16:8' | '18:6' | '14:10' | '20:4',
        targetHours: 16,
        startTime: timestamp,
        endTime: timestamp,
        history: [ { startTime, endTime, targetHours, plan, durationHours, achieved } ]
    },
    streakFreeze: {                    // Streak Freeze Shield system
        month: 'YYYY-MM',
        shieldsRemaining: 2,
        maxShields: 2,
        frozenDates: []
    },
    prestige: {                        // Prestige avatar frames & verified streak
        frameId: 'novice',
        verifiedStreak: 0,
        unlockedFrames: ['novice']
    },
    pet: {                             // Fitness Pet Companion (v5.9.33)
        selectedPetId: 'blaze' | 'titan' | 'zen' | null,
        activeDays: 1,
        activeDates: ['YYYY-MM-DD'],
        unlockedPets: [],
        lastStageNotified: 1
    },
    mealCombos: [ ... ],               // Custom meal combos
    favorites: [ ... ],                // Starred food items
    collapsedSections: { ... }         // Accordion open/collapsed states
}
```

---

## 📍 3. Code Index by Line Range in `public/app.js` (Updated v5.9.44)

> Check line ranges here before reading code. Use targeted line ranges with `read_file` to minimize token consumption.

- **L1 – L310**: State Definition, Default State, Asian BMI Criteria & Meal Sanitizers (`APP_VERSION`, `getBmiDetails`, default `state`, `periodTracker`, `pet`, `cleanDuplicateMealLogs`, `sanitizeMealLogItemWithMeta`, `sanitizeMealLogItem`)
- **[MODULARIZED]**: Sound Effects & Web Audio Synthesizer ➔ `public/sound-effects.js` (171 lines)
- **L311 – L511**: Storage Engine & Core State (`loadState`, `saveState` with `QuotaExceededError` cache pruning)
- **[MODULARIZED]**: Prestige Avatar Frames, Anti-Cheat & App Tour Guide ➔ `public/prestige-wardrobe.js` (888 lines, includes 11-step Interactive App Tour Guide with Period Tracker, Health-First UX, WHO Sugar/Sodium & Smart Nutrition Push slides)
- **L512 – L665**: Toast Watchdog Engine, UI Preloader & Mini Loader (`showToast`, `showMiniLoader`, `hideMiniLoader`, `initAppPreloader`, `dismissAppPreloader`)
- **[MODULARIZED]**: Web Push Notifications, FCM & Actionable Deep-Links Engine ➔ `public/web-push.js` (313 lines)
- **L666 – L928**: Theme & Smooth Accordions (`toggleTheme`, `animateSmoothAccordion`, `toggleCardSection`, `renderAllSectionCollapses`)
- **L929 – L1403**: Profile Targets, Asian BMI Health Classification & Macro Calculator (`getCalculatedTargets`, `getBmiDetails`, `applyBmrSafetyFloor`, `setDayType`, `renderAll`, `renderPeriodTracker`, `renderPetCompanionWidget`)
- **[MODULARIZED]**: Fitness Pet Companion & Evolution Engine ➔ `public/pet-companion.js` (1,423 lines, includes TCG Collectible Rarity Frames, Mythic Foil Effects & Admin Sandbox Engine)
- **[MODULARIZED]**: Smart Menstrual & Hormone Cycle Tracker Engine ➔ `public/period-tracker.js` (901 lines, female-only dynamic mount, 4-phase cycle calculation, triple-channel alert engine: Bell, Web Push & MeowNova empathy)
- **L1404 – L1506**: Macro Presets & Universal Food Search (`setMacroPreset`, `setProtein2gPerKg`, `adjustMacros`, `selectCategory`, `onSearchFood`, `clearFoodSearch`)
- **L1507 – L1979**: Custom Confirm Dialog & Cloud Food DB Sync (`showConfirmDialog`, `applyCentralFoodsFromCloud`, `renderFoodDatabaseExplorer`)
- **[MODULARIZED]**: Water Tracker & Hydration Engine ➔ `public/water-tracker.js` (165 lines)
- **[MODULARIZED]**: Body Weight, Workouts & Weekly Analytics Engine ➔ `public/body-tracker.js` (610 lines, with Asian BMI badge & Ideal Weight sync)
- **L1980 – L2286**: Date Tracker & Nutrition Progress Coordinator (`renderDateTrackerAndRecommendations`)
- **[MODULARIZED]**: Meal Combos & Visual Editor Engine ➔ `public/meal-combos.js` (678 lines, sanitizes items via `sanitizeMealLogItem`)
- **[MODULARIZED]**: Supplements & Vitamins Engine ➔ `public/supplements.js` (319 lines)
- **[MODULARIZED]**: Smart Coach Recommendations Engine ➔ `public/coach-engine.js` (405 lines)
- **L2287 – L2632**: Date Navigation & Daily Meals CRUD (`onDateChange`, `shiftDate`, `goToToday`, `addFoodItem`, `openFoodMealPicker`, `updateMealItemPortion`, `removeFoodItem`, `copyYesterdayMeals`)
- **[MODULARIZED]**: Daily Report, Changelog & App Updates Engine ➔ `public/daily-report.js` (280 lines)
- **[MODULARIZED]**: Intermittent Fasting (IF) Engine ➔ `public/fasting-engine.js` (431 lines)
- **[MODULARIZED]**: Visual Share Card (HTML5 Canvas) ➔ `public/share-card.js` (612 lines)
- **[MODULARIZED]**: Data Backup, Restore & PWA Engine ➔ `public/data-backup.js` (158 lines)
- **L2633 – L3328**: Copy Summary, Service Worker Bootstrap, Cloud State Merge Adapter & Day Rollover (`copyDailySummaryToClipboard`, `autoSyncMealByTime`, `checkDayRollover`, `applyCloudState` L2872–L3283 returning `{ localHadExtraData }`)
- **[MODULARIZED]**: Apple-Grade Modals & Profile Drawer ➔ `public/quick-add.js` (281 lines, standardized Quick Add item schema & auto-prompts App Tour on new version update)
- **[MODULARIZED]**: Health-First Hero, 7-Day Date Strip, Mobile Multi-Tab Bottom Nav & Daily Check-in ➔ `public/health-nav.js` (691 lines, includes Remaining Calories Hero, Quick Log Action Sheet, 7-Day Moving Average Weight Trend & always-visible WHO Sugar/Sodium Guardrail bars)
- **[MODULARIZED]**: Living App Companion & Milestone Confetti ➔ `public/living-companion.js` (959 lines, auto-dismisses revoked milestones & clears `sessionStorage` flags)
- **[MODULARIZED]**: MeowNova Mascot Companion & AI Health Coach ➔ `public/mascot-companion.js` (1,290 lines)
- **L3329 – L3368**: Window Global Handlers & Dynamic Exports (Global `window.xxx` bindings)

---

## 🪟 4. Modal Registry

| Modal DOM ID | Controller | Open / Close Functions | Purpose |
|---|---|---|---|
| `petStarterModal` | `pet-companion.js` | `openPetStarterModal()` / `closePetStarterModal()` | First-time selection of 3 elemental pet starters |
| `petCodexModal` | `pet-companion.js` | `openPetCodexModal()` / `closePetCodexModal()` | View active pet, mystery next stage silhouette, countdown & 5-stage codex |
| `petCardViewerModal` | `pet-companion.js` | `openPetCardViewer()` / `closePetCardViewer()` | Fullscreen high-resolution pet card modal with holographic foil frame |
| `profileSettingsModal` | `app.js` | `openProfileSettingsModal()` / `closeProfileSettingsModal()` | User profile, biometric targets, macro preferences |
| `changelogModal` | `app.js` | `openChangelogModal()` / `closeChangelogModal()` | User-centric release notes & feature highlights |
| `dailyReportModal` | `app.js` | `openDailyReportModal()` / `closeDailyReportModal()` | Daily nutrition summary table & macro breakdown |
| `aiSnapModal`      | `ai-snap.js` / `nutrition-scanner.js` | `openAiSnapModal()` / `openNutritionLabelScanner()` / `closeAiSnapModal()` | Food image & 7-Eleven nutrition label & barcode scanner |
| `addSupplementModal` | `supplements.js` | `openAddSupplementModal()` / `closeAddSupplementModal()` | Add vitamin/supplement with quick emoji presets |
| `quickAddModal` | `app.js` | `openQuickAddModal()` / `closeQuickAddModal()` | Quick calorie and protein logger |
| `foodMealPickerModal` | `app.js` | `openFoodMealPicker(...)` / `closeFoodMealPickerModal()` | Food meal slot selector (breakfast/lunch/dinner/snack) |
| `fastingCompleteModal` | `fasting-engine.js` | `openFastingCompleteModal()` / `closeFastingCompleteModal()` | Fasting session complete celebration & autophagy report |
| `prestigeWardrobeModal` | `prestige-wardrobe.js` | `openPrestigeWardrobeModal()` / `closePrestigeWardrobeModal()` | Avatar frames wardrobe & verified streak stats |
| `shareCardModal` | `share-card.js` | `openShareCardModal()` / `closeShareCardModal()` | Visual share card preview & export dialog |
| `mealComboEditModal` | `meal-combos.js` | `openMealComboEditor()` / `closeMealComboEditor()` | Visual multi-item portion adjustment & combo creator |
| `userNotificationsModal`| `app.js` | `openUserNotificationsModal()` / `closeUserNotificationsModal()` | In-app notification inbox from coach/admin |
| `shareCardModal` | `share-card.js` (L38) | `openShareCardModal()` / `closeShareCardModal()` | Canvas graphic daily summary share card |
| `prestigeWardrobeModal` | `prestige-wardrobe.js` | `openPrestigeWardrobeModal()` / `closePrestigeWardrobeModal()` | Avatar frames wardrobe & verified streak tiers |
| `appTourModal` | `prestige-wardrobe.js` | `openAppTourModal()` / `closeAppTourModal()` | 7-slide onboarding guide (including Pet Companion) and PWA install guide |
| `mealComboEditorModal` | `meal-combos.js` | `openMealComboEditor()` / `closeMealComboEditor()` | Visual meal combo builder and item portion editor |
| `companionTestModal` | `living-companion.js` | `openCompanionTestModal()` / `closeCompanionTestModal()` | Sandbox test launcher for Nova companion nudges |
| `confirmDialog` | `app.js` (L2279) | `showConfirmDialog()` / `closeConfirmDialog()` | Unified custom alert/confirm dialog |
| `userInspectModal` | `admin.js` | `inspectUser(uid)` / `closeUserInspectModal()` | User diary inspection modal (Admin only) |
| `sendMessageModal` | `admin.js` | `openSendMessageModal(...)` / `closeSendMessageModal()` | Push/in-app message composer (Admin only) |

---

## 🛡️ 5. Admin Dashboard Architecture (`admin.html` & `admin.js`)

Admin tab views switched via `switchAdminTab(tabId)`:
1. **`tabBtn_users` (`tabView_users`)**: User registry, live search, diary inspector, direct message triggers.
2. **`tabBtn_analytics` (`tabView_analytics`)**: Deep analytics, DAU metrics, device split (Mobile vs Desktop), Peak meal logging hours.
3. **`tabBtn_foods` (`tabView_foods`)**: Top 10 most logged foods across all users.
4. **`tabBtn_custom_presets` (`tabView_custom_presets`)**: User-created custom food presets.
5. **`tabBtn_message_logs` (`tabView_message_logs`)**: Notification dispatch audit logs.
6. **`tabBtn_system_changelog` (`tabView_system_changelog`)**: Technical & architectural release log.

---

## 🔒 6. Changelog Separation Rules

* **User Facing (`index.html` & `version.json`)**:
  * Show tangible features, health benefits, UI responsiveness.
  * Never mention technical terms (Admin, Firestore Rules, Cloud Functions, Indexes, CDP tests).
* **Admin Facing (`admin.html` Tab 6)**:
  * Document all architectural refactors, security rules, performance optimizations, and function audit references.

---

## 🚀 7. Mandatory Post-Code Workflow

```bash
# 1. Automated Verification (100% pass required)
node scripts/test-preflight.js
node scripts/test-browser-cdp.js

# 2. Commit & Push to Feature Branch
git add .
git commit -m "feat/fix: ..."
git push -u origin feature/<feature-name>

# 3. Deploy to UAT Channel
firebase hosting:channel:deploy uat --expires 30d
```
