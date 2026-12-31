"use strict";

/**
 * NovaFit Pro - Smart Personalized Nutrition Push Engine (Phase 1)
 * Pure, deterministic CommonJS module (zero external dependencies) for:
 *  - Per-user nutrition context extraction (cal, protein, WHO sugar/sodium, water, IF, period, supplements, streak, pet, sleep check-in)
 *  - Priority-based condition routing & smart suppression (never nags about meals already logged)
 *  - Curated Thai menu suggestion matched to user's remaining calorie/protein budget & favorites
 *  - Per-device LRU anti-repetition, daily cap & adaptive inactivity fatigue guards
 *  - Actionable deep-link URL builders
 */

const PET_NICKNAMES = {
    blaze: "Sparky",
    titan: "Rocky",
    zen: "Dewy"
};

const PET_STAGE_DAYS = [1, 3, 7, 14, 30];

const THAI_MENU_CATALOG = [
    { name: "อกไก่นึ่งมะนาว + ข้าวไรซ์เบอร์รี", cal: 410, p: 42, lowSodium: false, lowSugar: true, snack: false },
    { name: "สุกี้น้ำอกไก่ (ไม่ซดน้ำซุป)", cal: 340, p: 34, lowSodium: true, lowSugar: true, snack: false },
    { name: "ปลากะพงนึ่งซีอิ๊วอ่อน + ข้าวกล้อง", cal: 390, p: 36, lowSodium: true, lowSugar: true, snack: false },
    { name: "แซลมอนย่าง + สลัดผักสด", cal: 430, p: 34, lowSodium: true, lowSugar: true, snack: false },
    { name: "ต้มจืดเต้าหู้หมูสับสาหร่าย + ข้าวครึ่งทัพพี", cal: 320, p: 28, lowSodium: true, lowSugar: true, snack: false },
    { name: "ไข่ต้ม 2 ฟอง + สลัดอกไก่", cal: 310, p: 33, lowSodium: true, lowSugar: true, snack: false },
    { name: "ข้าวหน้าไก่ย่างเกลืออ่อน + บรอกโคลี", cal: 460, p: 40, lowSodium: true, lowSugar: true, snack: false },
    { name: "ลาบอกไก่ปรุงน้อย + ผักสด", cal: 280, p: 35, lowSodium: false, lowSugar: true, snack: false },
    { name: "ยำทูน่าในน้ำแร่ + ไข่ต้ม 1 ฟอง", cal: 260, p: 34, lowSodium: true, lowSugar: true, snack: false },
    { name: "สเต๊กอกไก่พริกไทยดำ + มันหวาน", cal: 490, p: 46, lowSodium: true, lowSugar: true, snack: false },
    { name: "ข้าวกะเพราอกไก่ไข่ดาว (ผัดน้ำ)", cal: 520, p: 42, lowSodium: false, lowSugar: true, snack: false },
    { name: "ข้าวต้มปลาช่อนขิงอ่อน", cal: 290, p: 26, lowSodium: true, lowSugar: true, snack: false },
    { name: "เกาเหลาเลือดหมู (ปรุงน้อย ไม่ซดน้ำ)", cal: 250, p: 27, lowSodium: true, lowSugar: true, snack: false },
    { name: "แกงเลียงกุ้งสด + ข้าวกล้องครึ่งทัพพี", cal: 260, p: 22, lowSodium: true, lowSugar: true, snack: false },
    { name: "ไข่ตุ๋นอกไก่สับ + ผักลวก", cal: 220, p: 26, lowSodium: true, lowSugar: true, snack: false },
    { name: "กรีกโยเกิร์ตไม่หวาน + อัลมอนด์ 10 เม็ด", cal: 190, p: 17, lowSodium: true, lowSugar: true, snack: true },
    { name: "เวย์โปรตีน 1 สกู๊ป + นมจืด", cal: 210, p: 30, lowSodium: true, lowSugar: true, snack: true },
    { name: "ไข่ต้ม 2 ฟอง + ฝรั่งครึ่งลูก", cal: 185, p: 14, lowSodium: true, lowSugar: true, snack: true },
    { name: "นมโปรตีนสูงสูตรไม่หวาน 1 ขวด", cal: 170, p: 28, lowSodium: true, lowSugar: true, snack: true },
    { name: "อกไก่นุ่ม 1 ซอง + ถั่วแระญี่ปุ่น", cal: 215, p: 31, lowSodium: true, lowSugar: true, snack: true }
];

const IGNORED_NAMES = new Set(["guest", "ผู้ใช้ทั่วไป", "ผู้ใช้งาน novafit pro", "anonymous", "user"]);

function addDaysIso(isoStr, days) {
    if (!isoStr || typeof isoStr !== "string") return "";
    const parts = isoStr.split("-").map(Number);
    if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return "";
    const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + days));
    return dt.toISOString().split("T")[0];
}

function diffDaysIso(dateStrA, dateStrB) {
    if (!dateStrA || !dateStrB) return null;
    const a = Date.parse(`${dateStrA}T00:00:00Z`);
    const b = Date.parse(`${dateStrB}T00:00:00Z`);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    return Math.round((a - b) / 86400000);
}

function formatNum(n) {
    const num = Math.round(Number(n) || 0);
    return num.toLocaleString("en-US");
}

function sanitizeFirstName(raw) {
    if (!raw || typeof raw !== "string") return "";
    let clean = raw.replace(/\([^)]*\)/g, "").trim();
    if (!clean) return "";
    if (IGNORED_NAMES.has(clean.toLowerCase())) return "";
    const first = clean.split(/\s+/)[0].trim();
    if (!first || IGNORED_NAMES.has(first.toLowerCase())) return "";
    return first.slice(0, 16);
}

/**
 * Fix preference key mismatch between Firestore main_schedule keys (streak_saver, hydration_weigh)
 * and client fcm_tokens.notificationPreferences keys (streakSaver, hydration).
 */
function normalizeSlotPreferenceAllowed(prefs, slotKey) {
    if (!prefs || typeof prefs !== "object") return true;
    switch (slotKey) {
        case "breakfast":
            return prefs.breakfast !== false;
        case "lunch":
            return prefs.lunch !== false;
        case "dinner":
            return prefs.dinner !== false;
        case "streak_saver":
        case "streakSaver":
            return prefs.streak_saver !== false && prefs.streakSaver !== false;
        case "hydration_weigh":
        case "hydration":
        case "hydration_behavior":
            return prefs.hydration_weigh !== false && prefs.hydration !== false;
        default:
            return prefs[slotKey] !== false;
    }
}

/**
 * Mirrors public/app.js getCalculatedTargets() for server-side nutrition target computation.
 */
function calculateUserTargets(stateInput, todayStr) {
    const st = (stateInput && typeof stateInput === "object") ? stateInput : {};
    const profile = (st.profile && typeof st.profile === "object") ? st.profile : {};
    const weightsByDate = (st.weightsByDate && typeof st.weightsByDate === "object") ? st.weightsByDate : {};

    let weight = Number(profile.weight) > 0 ? Number(profile.weight) : 65;
    const eligibleDates = Object.keys(weightsByDate)
        .filter((d) => (!todayStr || d <= todayStr) && Number(weightsByDate[d]) > 0)
        .sort();
    if (eligibleDates.length > 0) {
        const latestW = Number(weightsByDate[eligibleDates[eligibleDates.length - 1]]);
        if (Number.isFinite(latestW) && latestW > 0) weight = latestW;
    }

    const gender = profile.gender === "female" ? "female" : "male";
    const age = Number(profile.age) > 0 ? Number(profile.age) : 30;
    const height = Number(profile.height) > 0 ? Number(profile.height) : 170;
    const activity = Number(profile.activity) > 0 ? Number(profile.activity) : 1.55;
    const goalDiff = Number.isFinite(Number(profile.goalDiff)) ? Number(profile.goalDiff) : 0;
    const macros = (profile.macros && typeof profile.macros === "object")
        ? {
            p: Number(profile.macros.p) > 0 ? Number(profile.macros.p) : 30,
            c: Number(profile.macros.c) >= 0 && Number.isFinite(Number(profile.macros.c)) ? Number(profile.macros.c) : 40,
            f: Number(profile.macros.f) >= 0 && Number.isFinite(Number(profile.macros.f)) ? Number(profile.macros.f) : 30
        }
        : { p: 30, c: 40, f: 30 };

    const s = gender === "male" ? 5 : -161;
    const bmr = Math.round((10 * weight) + (6.25 * height) - (5 * age) + s);
    const tdee = Math.round(bmr * activity);
    let targetCal = Math.round(tdee * (1 + goalDiff / 100));

    const dayType = (st.dayTypeByDate && todayStr && st.dayTypeByDate[todayStr] === "rest")
        ? "rest"
        : "training";

    let pCal = Math.round(targetCal * (macros.p / 100));
    let cCal = Math.round(targetCal * (macros.c / 100));
    const fCal = Math.round(targetCal * (macros.f / 100));

    const smartCapEnabled = profile.smartProteinCap !== false;
    const isBalancedMode = macros.p === 30 && macros.c === 40 && macros.f === 30;
    const maxProteinPerKg = isBalancedMode
        ? (activity <= 1.375 ? 1.6 : 1.8)
        : (activity <= 1.375 ? 2.0 : 2.2);
    const maxPGram = Math.round(weight * maxProteinPerKg);
    const rawPGram = Math.round(pCal / 4);
    let proteinCapped = false;

    if (smartCapEnabled && rawPGram > maxPGram) {
        const cappedPCal = maxPGram * 4;
        const surplusCal = Math.max(0, pCal - cappedPCal);
        pCal = cappedPCal;
        cCal += surplusCal;
        proteinCapped = true;
    }

    if (dayType === "rest") {
        const oldCCal = cCal;
        cCal = Math.round(cCal * 0.85);
        targetCal -= (oldCCal - cCal);
    }

    const activityBonusMl = activity >= 1.725 ? 500 : activity >= 1.55 ? 300 : 0;
    const rawWaterMl = Math.round(weight * 35) + activityBonusMl;
    const waterTargetGlasses = Math.max(6, Math.round(rawWaterMl / 250));
    const waterTargetMl = waterTargetGlasses * 250;

    return {
        weight,
        gender,
        bmr,
        tdee,
        targetCal: Math.max(1000, targetCal),
        dayType,
        pGram: proteinCapped ? maxPGram : Math.round(pCal / 4),
        cGram: Math.round(cCal / 4),
        fGram: Math.round(fCal / 9),
        waterTargetGlasses,
        waterTargetMl,
        proteinCapped
    };
}

function hasValidMealOnDate(logsByDate, dateStr) {
    if (!logsByDate || !Array.isArray(logsByDate[dateStr])) return false;
    return logsByDate[dateStr].some((m) => m && typeof m === "object" && String(m.name || "").trim() !== "");
}

function calculateVerifiedStreak(logsByDate, streakFreeze, todayStr) {
    if (!logsByDate || typeof logsByDate !== "object" || !todayStr) return 0;
    const frozenSet = new Set(
        Array.isArray(streakFreeze && streakFreeze.frozenDates) ? streakFreeze.frozenDates : []
    );

    const activeOn = (d) => hasValidMealOnDate(logsByDate, d) || frozenSet.has(d);
    let cursor = activeOn(todayStr) ? todayStr : addDaysIso(todayStr, -1);
    let streak = 0;

    for (let i = 0; i < 400; i++) {
        if (!cursor || !activeOn(cursor)) break;
        streak++;
        cursor = addDaysIso(cursor, -1);
    }
    return streak;
}

function computePeriodContext(st, todayStr) {
    const empty = {
        cycleDay: null,
        daysUntilNextPeriod: null,
        isOnPeriod: false,
        isPeriodDueSoon: false,
        isLutealPms: false
    };
    const gender = st.profile && st.profile.gender;
    if (gender !== "female") return empty;
    const pt = st.periodTracker;
    if (!pt || !pt.lastPeriodStart || pt.notificationsEnabled === false) return empty;

    const cycleLength = Math.max(20, Math.min(45, Number(pt.cycleLength) || 28));
    const periodDuration = Math.max(2, Math.min(10, Number(pt.periodDuration) || 5));
    const daysSinceStart = diffDaysIso(todayStr, pt.lastPeriodStart);
    if (daysSinceStart === null || daysSinceStart < 0) return empty;

    const cycleDay = (daysSinceStart % cycleLength) + 1;
    const daysUntilNextPeriod = cycleLength - (daysSinceStart % cycleLength);
    const todayLog = st.periodByDate && st.periodByDate[todayStr];
    const isOnPeriod = !!(todayLog && todayLog.isPeriod) || cycleDay <= periodDuration;
    const isPeriodDueSoon = !isOnPeriod && daysUntilNextPeriod >= 0 && daysUntilNextPeriod <= 2;
    const isLutealPms = !isOnPeriod && daysUntilNextPeriod >= 1 && daysUntilNextPeriod <= 5;

    return { cycleDay, daysUntilNextPeriod, isOnPeriod, isPeriodDueSoon, isLutealPms };
}

function buildUserNutritionContext(userDoc, deviceDoc, todayStr, nowBangkok) {
    const uDoc = (userDoc && typeof userDoc === "object") ? userDoc : {};
    const dDoc = (deviceDoc && typeof deviceDoc === "object") ? deviceDoc : {};
    const st = (uDoc.state && typeof uDoc.state === "object") ? uDoc.state : {};
    const logsByDate = (st.logsByDate && typeof st.logsByDate === "object") ? st.logsByDate : {};

    const firstName = sanitizeFirstName(st.userDisplayName)
        || sanitizeFirstName(uDoc.displayName)
        || sanitizeFirstName(dDoc.userDisplayName)
        || "";
    const namePrefix = firstName ? `${firstName}! ` : "";

    const targets = calculateUserTargets(st, todayStr);
    const todayLogs = Array.isArray(logsByDate[todayStr]) ? logsByDate[todayStr].filter(Boolean) : [];

    let sumCal = 0;
    let sumP = 0;
    let sumC = 0;
    let sumF = 0;
    let sumSugar = 0;
    let sumSodium = 0;
    let hasBreakfast = false;
    let hasLunch = false;
    let hasDinner = false;
    let hasSnack = false;

    todayLogs.forEach((m) => {
        sumCal += Number(m.cal) || 0;
        sumP += Number(m.p) || 0;
        sumC += Number(m.c) || 0;
        sumF += Number(m.f) || 0;
        sumSugar += Number(m.sugar) || 0;
        sumSodium += Number(m.sodium) || 0;
        const meal = String(m.meal || "").toLowerCase();
        if (meal === "breakfast") hasBreakfast = true;
        else if (meal === "lunch") hasLunch = true;
        else if (meal === "dinner") hasDinner = true;
        else if (meal === "snack") hasSnack = true;
    });

    sumCal = Math.round(sumCal);
    sumP = Math.round(sumP * 10) / 10;
    sumC = Math.round(sumC * 10) / 10;
    sumF = Math.round(sumF * 10) / 10;
    sumSugar = Math.round(sumSugar * 10) / 10;
    sumSodium = Math.round(sumSodium);

    const remCal = targets.targetCal - sumCal;
    const remP = Math.max(0, Math.round((targets.pGram - sumP) * 10) / 10);
    const calPct = targets.targetCal > 0 ? Math.round((sumCal / targets.targetCal) * 100) : 0;
    const pPct = targets.pGram > 0 ? Math.round((sumP / targets.pGram) * 100) : 0;
    const isOverCal = remCal < -100;
    const overCalAmount = isOverCal ? Math.abs(Math.round(remCal)) : 0;

    // Water normalization (supports legacy ml values > 30)
    const waterLogs = (st.waterByDate && typeof st.waterByDate === "object") ? st.waterByDate : {};
    let rawWater = 0;
    if (typeof waterLogs[todayStr] === "number" && Number.isFinite(waterLogs[todayStr])) {
        rawWater = Math.max(0, waterLogs[todayStr]);
    } else if (uDoc.stats && typeof uDoc.stats.waterGlassesToday === "number") {
        rawWater = Math.max(0, uDoc.stats.waterGlassesToday);
    }
    const waterGlasses = rawWater > 30 ? Math.round(rawWater / 250) : Math.round(rawWater);
    const waterMl = waterGlasses * 250;
    const waterPct = targets.waterTargetMl > 0
        ? Math.round((waterMl / targets.waterTargetMl) * 100)
        : 0;
    const remWaterGlasses = Math.max(0, targets.waterTargetGlasses - waterGlasses);

    // Daily Sleep / Energy Check-in
    const checkIn = (st.checkInByDate && st.checkInByDate[todayStr] && typeof st.checkInByDate[todayStr] === "object")
        ? st.checkInByDate[todayStr]
        : {};

    // Intermittent Fasting
    const fasting = (st.fasting && typeof st.fasting === "object") ? st.fasting : {};
    const isFasting = !!fasting.isFasting && !!fasting.startTime;
    const fastingPlan = String(fasting.plan || "16:8");
    const fastingTargetHours = Math.max(1, Number(fasting.targetHours) || 16);
    let nowEpochMs = Date.now();
    if (typeof nowBangkok === "number" && Number.isFinite(nowBangkok)) {
        nowEpochMs = nowBangkok;
    } else if (nowBangkok instanceof Date) {
        nowEpochMs = nowBangkok.getTime();
    } else if (nowBangkok && typeof nowBangkok.epochMs === "number" && Number.isFinite(nowBangkok.epochMs)) {
        nowEpochMs = nowBangkok.epochMs;
    }
    let fastingElapsedHours = 0;
    let fastingRemainingMins = 0;
    let isNearFastComplete = false;
    let isFastCompleted = false;
    if (isFasting) {
        const startMs = typeof fasting.startTime === "number" ? fasting.startTime : Date.parse(fasting.startTime);
        if (Number.isFinite(startMs) && startMs > 0) {
            fastingElapsedHours = Math.max(0, (nowEpochMs - startMs) / 3600000);
            fastingRemainingMins = Math.max(0, Math.round((fastingTargetHours - fastingElapsedHours) * 60));
            isFastCompleted = fastingElapsedHours >= fastingTargetHours;
            isNearFastComplete = !isFastCompleted && fastingRemainingMins > 0 && fastingRemainingMins <= 45;
        }
    }

    // Period Tracker (female only)
    const periodInfo = computePeriodContext(st, todayStr);

    // Supplements
    const suppList = Array.isArray(st.supplementList) ? st.supplementList.filter((x) => x && x.id) : [];
    const daySupps = st.supplementsByDate && st.supplementsByDate[todayStr];
    const takenIds = new Set();
    if (Array.isArray(daySupps)) {
        daySupps.forEach((id) => { if (id) takenIds.add(id); });
    } else if (daySupps && typeof daySupps === "object") {
        Object.keys(daySupps).forEach((id) => { if (daySupps[id]) takenIds.add(id); });
    }
    const untakenSupps = suppList.filter((s) => !takenIds.has(s.id));
    const totalSupps = suppList.length;
    const takenSupps = Math.max(0, totalSupps - untakenSupps.length);
    const remainingSupps = untakenSupps.length;
    const nextUntakenSuppName = untakenSupps[0] ? String(untakenSupps[0].name || "วิตามิน") : "";

    // Streak & shields
    const streakFreeze = (st.streakFreeze && typeof st.streakFreeze === "object") ? st.streakFreeze : {};
    const verifiedStreak = calculateVerifiedStreak(logsByDate, streakFreeze, todayStr);
    const shieldsRemaining = Number.isFinite(Number(streakFreeze.shieldsRemaining))
        ? Math.max(0, Number(streakFreeze.shieldsRemaining))
        : 0;

    // Pet companion
    const pet = (st.pet && typeof st.pet === "object") ? st.pet : {};
    const petId = pet.selectedPetId || null;
    const petNickname = petId ? (PET_NICKNAMES[petId] || "") : "";
    const petActiveDays = Math.max(
        Array.isArray(pet.activeDates) ? pet.activeDates.length : 0,
        Number(pet.activeDays) || 0
    );
    const nextThreshold = PET_STAGE_DAYS.find((t) => t > petActiveDays) || null;
    const daysToNextStage = nextThreshold !== null ? Math.max(0, nextThreshold - petActiveDays) : null;

    // Days since last logged meal (for adaptive fatigue guard)
    const loggedDates = Object.keys(logsByDate)
        .filter((d) => d <= todayStr && hasValidMealOnDate(logsByDate, d))
        .sort();
    const daysSinceLastLog = loggedDates.length > 0
        ? diffDaysIso(todayStr, loggedDates[loggedDates.length - 1])
        : null;

    return {
        firstName,
        namePrefix,
        targets,
        mealsCount: todayLogs.length,
        hasBreakfast,
        hasLunch,
        hasDinner,
        hasSnack,
        sumCal,
        sumP,
        sumC,
        sumF,
        sumSugar,
        sumSodium,
        remCal,
        remP,
        calPct,
        pPct,
        isOverCal,
        overCalAmount,
        highSugar: sumSugar >= 20,
        overSugar: sumSugar > 24,
        highSodium: sumSodium >= 1600,
        overSodium: sumSodium > 2000,
        waterGlasses,
        waterMl,
        waterTargetGlasses: targets.waterTargetGlasses,
        waterTargetMl: targets.waterTargetMl,
        waterPct,
        remWaterGlasses,
        dayType: targets.dayType,
        sleep: checkIn.sleep || null,
        energy: checkIn.energy || null,
        isFasting,
        fastingPlan,
        fastingTargetHours,
        fastingElapsedHours: Math.round(fastingElapsedHours * 10) / 10,
        fastingRemainingMins,
        isNearFastComplete,
        isFastCompleted,
        ...periodInfo,
        totalSupps,
        takenSupps,
        remainingSupps,
        nextUntakenSuppName,
        verifiedStreak,
        shieldsRemaining,
        petId,
        petNickname,
        petActiveDays,
        daysToNextStage,
        daysSinceLastLog,
        customPresets: Array.isArray(st.customPresets) ? st.customPresets : [],
        favorites: Array.isArray(st.favorites) ? st.favorites : []
    };
}

/**
 * Selects a Thai menu suggestion matching user's remaining calorie/protein budget and WHO guardrails.
 */
function pickSmartMenuSuggestion(ctx, options = {}) {
    const remCal = Number(ctx && ctx.remCal) || 450;
    const remP = Number(ctx && ctx.remP) || 30;
    const preferSnack = !!options.snack;
    const avoidHighSodium = !!(ctx && (ctx.overSodium || ctx.highSodium));
    const avoidHighSugar = !!(ctx && (ctx.overSugar || ctx.highSugar));

    // Check user's custom presets / favorites first if macros fit reasonably
    const userPresets = Array.isArray(ctx && ctx.customPresets) ? ctx.customPresets : [];
    const favSet = new Set(Array.isArray(ctx && ctx.favorites) ? ctx.favorites : []);
    const customCandidates = userPresets
        .filter((item) => item && item.name)
        .map((item) => {
            const cal = Number(item.calories !== undefined ? item.calories : item.cal) || 0;
            const p = Number(item.protein !== undefined ? item.protein : item.p) || 0;
            const sodium = Number(item.sodium) || 0;
            const sugar = Number(item.sugar) || 0;
            return {
                name: String(item.name).trim(),
                cal,
                p,
                lowSodium: sodium <= 550,
                lowSugar: sugar <= 6,
                isFav: favSet.has(item.name)
            };
        })
        .filter((c) => c.cal > 0 && c.cal <= Math.max(250, remCal + 80) && c.p >= Math.min(18, remP * 0.45))
        .filter((c) => (!avoidHighSodium || c.lowSodium) && (!avoidHighSugar || c.lowSugar));

    if (customCandidates.length > 0 && !preferSnack) {
        customCandidates.sort((a, b) => {
            const scoreA = (a.isFav ? 12 : 0) + (a.p / Math.max(1, a.cal)) * 100 - Math.abs(a.cal - remCal) * 0.04;
            const scoreB = (b.isFav ? 12 : 0) + (b.p / Math.max(1, b.cal)) * 100 - Math.abs(b.cal - remCal) * 0.04;
            return scoreB - scoreA;
        });
        return customCandidates[0];
    }

    let pool = THAI_MENU_CATALOG.filter((m) => (preferSnack ? m.snack : !m.snack));
    if (avoidHighSodium) {
        const lowNaPool = pool.filter((m) => m.lowSodium);
        if (lowNaPool.length > 0) pool = lowNaPool;
    }
    if (avoidHighSugar) {
        const lowSugarPool = pool.filter((m) => m.lowSugar);
        if (lowSugarPool.length > 0) pool = lowSugarPool;
    }

    const desiredCal = Math.max(180, Math.min(remCal, preferSnack ? 260 : 580));
    const scored = pool.map((m) => {
        const calDiff = Math.abs(m.cal - desiredCal);
        const overPenalty = m.cal > remCal + 60 ? (m.cal - remCal) * 0.5 : 0;
        const pCover = Math.min(m.p, Math.max(1, remP)) * 1.6;
        const score = pCover - calDiff * 0.08 - overPenalty;
        return { item: m, score };
    });
    scored.sort((a, b) => b.score - a.score);
    return scored[0] ? scored[0].item : THAI_MENU_CATALOG[1];
}

/**
 * Picks a template avoiding recently sent template IDs (LRU anti-repetition).
 */
function pickLruTemplate(pool, recentTemplateIds, rng = Math.random) {
    if (!Array.isArray(pool) || pool.length === 0) return null;
    if (pool.length === 1) return pool[0];
    const recent = Array.isArray(recentTemplateIds) ? recentTemplateIds : [];
    const unseen = pool.filter((t) => !recent.includes(t.id));

    if (unseen.length > 0) {
        const idx = Math.floor(rng() * unseen.length) % unseen.length;
        return unseen[idx];
    }

    // All seen: choose the one seen longest ago (smallest index in recent array)
    let best = pool[0];
    let bestPos = Infinity;
    pool.forEach((t) => {
        const pos = recent.lastIndexOf(t.id);
        if (pos < bestPos) {
            bestPos = pos;
            best = t;
        }
    });
    return best;
}

function buildDeepLinkUrl(action, meal) {
    if (!action) return "./";
    const params = [`action=${encodeURIComponent(action)}`];
    if (meal) params.push(`meal=${encodeURIComponent(meal)}`);
    return `./?${params.join("&")}`;
}

function interpolateText(template, vars) {
    let text = String(template || "");
    Object.keys(vars || {}).forEach((k) => {
        text = text.replace(new RegExp(`\\{${k}\\}`, "g"), String(vars[k]));
    });
    return text;
}

function getConditionTemplates(condition, ctx, menu) {
    const pName = ctx.namePrefix;
    const calLeft = formatNum(Math.max(0, ctx.remCal));
    const overCal = formatNum(ctx.overCalAmount);
    const remP = Math.round(ctx.remP);
    const sumCal = formatNum(ctx.sumCal);
    const targetCal = formatNum(ctx.targets.targetCal);
    const sumP = Math.round(ctx.sumP);
    const targetP = Math.round(ctx.targets.pGram);
    const sumSugar = Math.round(ctx.sumSugar * 10) / 10;
    const sumSodium = formatNum(ctx.sumSodium);
    const waterG = ctx.waterGlasses;
    const waterT = ctx.waterTargetGlasses;
    const remW = ctx.remWaterGlasses;
    const waterPct = ctx.waterPct;
    const fastHrs = ctx.fastingElapsedHours;
    const fastRem = ctx.fastingRemainingMins;
    const suppName = ctx.nextUntakenSuppName || "วิตามิน";
    const menuName = menu ? menu.name : "สุกี้น้ำอกไก่";
    const menuCal = menu ? menu.cal : 340;
    const menuP = menu ? menu.p : 34;
    const petHint = (ctx.petNickname && ctx.daysToNextStage !== null && ctx.daysToNextStage <= 2)
        ? ` (น้อง ${ctx.petNickname} รออัปร่างอีก ${ctx.daysToNextStage} วัน!)`
        : "";
    const shieldHint = ctx.shieldsRemaining > 0
        ? ` (มีโล่น้ำแข็งสำรอง ${ctx.shieldsRemaining} อัน)`
        : " (ไม่มีโล่น้ำแข็งสำรองแล้ว!)";
    const periodDayText = ctx.isOnPeriod
        ? `ช่วงมีประจำเดือนวันที่ ${ctx.cycleDay}`
        : `ใกล้รอบเดือนอีก ${ctx.daysUntilNextPeriod} วัน`;

    const POOLS = {
        breakfast_fasting_support: [
            { id: "bf_if_1", title: "⏳ ช่วง Fasting กำลังไปได้สวย", body: `${pName}คุณฟาสต์แผน ${ctx.fastingPlan} มาได้ ${fastHrs} ชม.แล้ว (เหลืออีก ${fastRem} นาที) จิบน้ำเปล่าหรือกาแฟดำช่วยลดหิวได้นะ` },
            { id: "bf_if_2", title: "🧘 สู้ๆ กับช่วง IF เช้านี้", body: `${pName}อีก ${fastRem} นาทีจะครบเป้า ${ctx.fastingPlan} แล้ว แตะดูนาฬิกา IF พร้อมวางแผนมื้อแรกเน้นโปรตีนได้เลย!` },
            { id: "bf_if_3", title: "✨ อดทนอีกนิดใกล้ครบเป้า IF", body: `${pName}ตอนนี้ฟาสต์ต่อเนื่อง ${fastHrs} ชม.แล้ว อย่าลืมจิบน้ำเปล่าเพิ่มความสดชื่นช่วงเช้านะครับ` }
        ],
        breakfast_logged_sugar_watch: [
            { id: "bf_sug_1", title: "🍬 เช็กน้ำตาลมื้อเช้านิดนึง", body: `${pName}บันทึกมื้อเช้าแล้ว แต่ยอดน้ำตาลแตะ ${sumSugar}g (เกินเกณฑ์ 24g) มื้อต่อไปเลือกเมนูไม่หวานจะบาลานซ์สุดๆ!` },
            { id: "bf_sug_2", title: "⚖️ เตือนเบาๆ เรื่องน้ำตาลวันนี้", body: `${pName}เช้านี้ได้น้ำตาลไป ${sumSugar}g แล้วนะ ช่วงสายจิบน้ำเปล่าและงดน้ำหวานช่วยคุมระดับน้ำตาลได้เยอะเลย` },
            { id: "bf_sug_3", title: "💡 ทริคบาลานซ์น้ำตาลหลังมื้อเช้า", body: `${pName}น้ำตาลวันนี้ ${sumSugar}g เกินเกณฑ์ WHO เล็กน้อย ลองเดินยืดเส้นสัก 10 นาทีและเน้นโปรตีน+ผักมื้อเที่ยงครับ` }
        ],
        breakfast_period_care: [
            { id: "bf_per_1", title: "🌸 ดูแลตัวเองช่วงรอบเดือนนะ", body: `${pName}${periodDayText} ลองเติมมื้อเช้าอุ่นๆ ที่มีธาตุเหล็กและโปรตีน เช่น ไข่ต้มหรือข้าวต้มร้อนๆ สบายท้องครับ` },
            { id: "bf_per_2", title: "💖 เช้านี้อ่อนโยนกับร่างกายกัน", body: `${pName}${periodDayText} ไม่ต้องกดดันเรื่องแคลเกินไปนะ แวะทานมื้อเช้ามีประโยชน์แล้วถ่ายรูปเก็บไว้ได้เลย` },
            { id: "bf_per_3", title: "🫖 เติมพลังรับวันอ่อนล้า", body: `${pName}${periodDayText} แนะนำอาหารย่อยง่ายและน้ำอุ่นตอนเช้า ช่วยลดอาการเพลียและปวดเมื่อยได้ดีเลยครับ` }
        ],
        breakfast_low_sleep: [
            { id: "bf_slp_1", title: "😴 นอนน้อย เช้านี้เน้นโปรตีนนะ", body: `${pName}เห็นว่าเมื่อคืนนอนน้อย มื้อเช้าลองเน้นโปรตีนสูง (เช่น ไข่ 2 ฟอง+อกไก่) จะช่วยลดอาการโหยหวานช่วงบ่ายได้!` },
            { id: "bf_slp_2", title: "☀️ กู้พลังหลังนอนไม่พอ", body: `${pName}เช้านี้จิบน้ำ 1 แก้วแล้วเติมมื้อเช้ามีโปรตีนดีๆ สมองจะได้ตื่นตัวไม่ล้าทั้งวันครับ` },
            { id: "bf_slp_3", title: "🍳 ทริคเช้านี้อิ่มนานไม่เพลีย", body: `${pName}วันที่พักผ่อนน้อย ร่างกายจะอยากของหวานง่าย ลองเริ่มด้วยโปรตีนและคาร์บเชิงซ้อนแล้วบันทึกไว้เลย!` }
        ],
        breakfast_missing_rest: [
            { id: "bf_rest_1", title: "🛋️ วันพักสบายๆ เติมมื้อเช้ากัน", body: `${pName}วันนี้โหมดวันพัก (เป้า ${targetCal} kcal • โปรตีน ${targetP}g) แวะถ่ายรูปมื้อเช้า 3 วิให้ระบบช่วยคุมสมดุลให้เลย` },
            { id: "bf_rest_2", title: "☀️ อรุณสวัสดิ์วันพักผ่อน", body: `${pName}วันพักเน้นโปรตีนซ่อมแซมกล้ามเนื้อและคาร์บพอดีๆ เช้านี้ทานอะไรแตะบันทึกไว้ได้เลยครับ` },
            { id: "bf_rest_3", title: "🥑 เริ่มเช้าวันพักอย่างสมดุล", body: `${pName}เป้าวันนี้อยู่ที่ ${targetCal} kcal บันทึกมื้อเช้าไว้ก่อนจะช่วยกะมื้อเที่ยงและเย็นได้แม่นยำขึ้นเยอะเลย` }
        ],
        breakfast_missing_training: [
            { id: "bf_tr_1", title: "🏋️ วันซ้อม! เติมโปรตีนเปิดวัน", body: `${pName}วันนี้วันซ้อม (เป้า ${targetCal} kcal • โปรตีน ${targetP}g) เริ่มเช้าด้วยโปรตีนดีๆ แล้วถ่ายรูปเก็บไว้ได้เลย` },
            { id: "bf_tr_2", title: "☀️ เช้านี้พร้อมลุยวันซ้อมมั้ย?", body: `${pName}ยังไม่เห็นมื้อเช้าเลย เติมพลังงานดีๆ รองท้องก่อนลุยงานและออกกำลังกายกันครับ` },
            { id: "bf_tr_3", title: "🍳 เก็บแต้มโปรตีนมื้อแรกของวัน", body: `${pName}เป้าโปรตีนวันนี้ ${targetP}g ถ้าแบ่งเติมตั้งแต่เช้า 25–30g จะเก็บครบได้สบายไม่ต้องอัดตอนเย็น!` }
        ],
        lunch_if_break_fast: [
            { id: "ln_if_1", title: ctx.isFastCompleted ? "🎉 ครบชั่วโมง IF แล้ว!" : "⏰ ใกล้ครบเป้า IF แล้ว!", body: `${pName}${ctx.isFastCompleted ? `ฟาสต์ ${ctx.fastingPlan} ครบ ${fastHrs} ชม.แล้ว` : `อีก ${fastRem} นาทีจะครบ ${ctx.fastingPlan}`} แนะนำเปิดมื้อแรกด้วยโปรตีนย่อยง่าย + ผักสดนะ (โควตาวันนี้ ${calLeft} kcal)` },
            { id: "ln_if_2", title: "🥗 เตรียมเปิดมื้อแรกแบบสมดุล", body: `${pName}หลังจบช่วงฟาสต์ ${ctx.fastingPlan} ควรเลี่ยงของหวานจัดๆ และเริ่มจากโปรตีนดีๆ ก่อนนะครับ เป้าโปรตีนวันนี้ ${targetP}g` },
            { id: "ln_if_3", title: "✨ จบ IF สวยๆ ด้วยมื้อเที่ยงดีๆ", body: `${pName}วันนี้ยังมีโควตาเหลือเต็ม ${calLeft} kcal เปิดมื้อแรกอย่างค่อยเป็นค่อยไปแล้วแตะบันทึกได้เลยครับ` }
        ],
        lunch_logged_micro_guard: [
            { id: "ln_mic_1", title: "🧂 เช็กสมดุลน้ำตาล/โซเดียมเที่ยงนี้", body: `${pName}บันทึกเที่ยงแล้ว แต่ตอนนี้${ctx.overSodium ? `โซเดียม ${sumSodium}mg` : `น้ำตาล ${sumSugar}g`} เริ่มเกินเกณฑ์ WHO บ่ายนี้จิบน้ำเพิ่มช่วยบาลานซ์ได้ดีมาก!` },
            { id: "ln_mic_2", title: "💧 เตือนดูแลสุขภาพหลังมื้อเที่ยง", body: `${pName}ยอดตอนนี้ ${sumCal} kcal (${ctx.overSodium ? `โซเดียม ${sumSodium}mg` : `น้ำตาล ${sumSugar}g`}) เย็นนี้ลองเลือกเมนูรสอ่อนๆ ไม่ซดน้ำซุปนะครับ` },
            { id: "ln_mic_3", title: "🛡️ รู้ทันโซเดียม & น้ำตาลวันนี้", body: `${pName}บ่ายนี้ดื่มน้ำเปล่าเพิ่มอีก 2 แก้วและเลี่ยงของหวานช่วยลดบวมและคืนสมดุลให้ร่างกายได้เลยครับ` }
        ],
        lunch_first_meal: [
            { id: "ln_fm_1", title: "🍱 มื้อแรกของวัน จัดเต็มโปรตีนนะ", body: `${pName}ยังไม่เห็นมื้อเช้าเลย มื้อเที่ยงนี้มีโควตาเหลือ ${calLeft} kcal • โปรตีน ${remP}g ถ่ายรูปเมนูเที่ยงเก็บไว้ได้เลย!` },
            { id: "ln_fm_2", title: "☀️ เที่ยงแล้ว อย่าปล่อยให้ท้องว่าง", body: `${pName}งานยุ่งแค่ไหนก็แวะเติมพลังหน่อยนะ โควตาวันนี้เหลืออีก ${calLeft} kcal เลือกโปรตีนสัก 30–40g จะอิ่มยาวถึงเย็นเลย` },
            { id: "ln_fm_3", title: "🍗 เริ่มบันทึกมื้อแรกตอนเที่ยงกัน", body: `${pName}แตะถ่ายรูปจานข้าวเที่ยง 3 วิ เดี๋ยวระบบช่วยประเมินแคลอรีและโปรตีนที่เหลือให้ทันทีครับ` }
        ],
        lunch_sugar_guard: [
            { id: "ln_sug_1", title: "🥤 เที่ยงนี้เลี่ยงหวานนิดนึงนะ", body: `${pName}วันนี้น้ำตาลสะสมไป ${sumSugar}g แล้ว มื้อเที่ยงเลือกน้ำเปล่าหรือกาแฟไม่หวานแทน จะยังเหลือโควตาแคลสวยๆ อีก ${calLeft} kcal!` },
            { id: "ln_sug_2", title: "⚖️ กฎเหล็กมื้อเที่ยง: งดเครื่องดื่มหวาน", body: `${pName}เช้านี้น้ำตาลแตะ ${sumSugar}g (เกณฑ์ WHO ≤ 24g) เที่ยงนี้เน้นโปรตีน ${remP > 30 ? "สัก 35g" : `อีก ${remP}g`} คู่ผักสดจะดีมากๆ` },
            { id: "ln_sug_3", title: "💡 สลับน้ำหวานเป็นน้ำเปล่าประหยัดแคล", body: `${pName}ตอนนี้เหลือพลังงาน ${calLeft} kcal แต่ค่าน้ำตาลอยู่ที่ ${sumSugar}g แล้ว ลองเลือกมื้อเที่ยงรสธรรมชาติช่วยคุมพลังงานได้สบายครับ` }
        ],
        lunch_remaining_budget: [
            { id: "ln_rem_1", title: "🍱 โควตามื้อเที่ยงของคุณวันนี้", body: `${pName}ยังเหลือ ${calLeft} kcal • โปรตีนอีก ${remP}g (${ctx.dayType === "rest" ? "วันพัก" : "วันซ้อม"}) เที่ยงนี้จัดเมนูโปรตีนดีๆ แล้วถ่ายรูปเก็บไว้เลย!` },
            { id: "ln_rem_2", title: "🥗 เช็กงบพลังงานก่อนสั่งมื้อเที่ยง", body: `${pName}เช้านี้ทานไป ${sumCal} kcal แล้ว เหลือโควตา ${calLeft} kcal และโปรตีนอีก ${remP}g เลือกทานได้แบบสบายใจเลยครับ` },
            { id: "ln_rem_3", title: "💪 พักเที่ยงเติมโปรตีนกลางวันกัน", body: `${pName}โปรตีนยังขาดอีก ${remP}g เติมมื้อเที่ยงสัก 30–40g จะช่วยให้ตอนเย็นไม่ต้องรีบอัดโปรตีนนะ` }
        ],
        hydration_critical: [
            { id: "hy_cr_1", title: "💧 บ่ายนี้ร่างกายต้องการน้ำด่วน!", body: `${pName}วันนี้เพิ่งดื่มน้ำไป ${waterG}/${waterT} แก้ว (${waterPct}%) ลุกไปจิบสัก 1–2 แก้วตอนนี้ สมองจะโล่งขึ้นทันที!` },
            { id: "hy_cr_2", title: "🥱 เพลียๆ บ่ายนี้อาจแค่ขาดน้ำนะ", body: `${pName}ยอดน้ำตอนนี้อยู่ที่ ${waterG}/${waterT} แก้ว ยังขาดอีก ${remW} แก้ว แวะเติมน้ำเย็นๆ สักแก้วแก้ง่วงได้เลย` },
            { id: "hy_cr_3", title: "⚡ เติมน้ำกระตุ้นระบบเผาผลาญ", body: `${pName}เหลืออีก ${remW} แก้วกว่าจะครบเป้า (ตอนนี้ ${waterPct}%) แตะเปิดการ์ดน้ำดื่มแล้วจดแก้วแรกบ่ายนี้กัน!` }
        ],
        hydration_moderate: [
            { id: "hy_md_1", title: "🥤 อีกนิดเดียวจะแตะครึ่งทางแล้ว!", body: `${pName}ดื่มน้ำไปแล้ว ${waterG}/${waterT} แก้ว (${waterPct}%) จิบเพิ่มอีก 1–2 แก้วผิวใสและสดชื่นตลอดบ่ายเลย` },
            { id: "hy_md_2", title: "💧 เติมความชุ่มชื่นรอบบ่าย", body: `${pName}ตอนนี้ยังขาดน้ำอีก ${remW} แก้ว ค่อยๆ จิบระหว่างทำงานช่วยให้ไม่หิวจุกจิกช่วงเย็นด้วยนะ` },
            { id: "hy_md_3", title: "🌊 ไปได้สวยแล้วเรื่องน้ำดื่ม!", body: `${pName}บันทึกไว้ ${waterG} แก้วแล้ว เติมเพิ่มอีกหน่อยให้ครบเป้า ${waterT} แก้วกันครับ` }
        ],
        afternoon_sleep_craving_guard: [
            { id: "af_slp_1", title: "😴 บ่ายนี้อาจโหยของหวานจากนอนน้อย", body: `${pName}เมื่อคืนนอนน้อย ช่วงบ่ายฮอร์โมนหิวจะพุ่งง่าย แวะจิบน้ำเย็น 1 แก้ว + เดินยืดเส้น 2 นาทีก่อนหาขนมนะ` },
            { id: "af_slp_2", title: "🧠 กู้สมาธิบ่ายนี้แบบไม่พึ่งน้ำตาล", body: `${pName}เห็นเช็กอินว่านอนน้อย จิบน้ำเปล่า (ตอนนี้ ${waterG}/${waterT} แก้ว) ช่วยลดอาการง่วงและโหยชาไข่มุกได้จริงครับ` },
            { id: "af_slp_3", title: "💡 ทริคผ่านช่วงบ่ายหลังพักผ่อนน้อย", body: `${pName}ถ้าเริ่มง่วง ลองดื่มน้ำเปล่า 1 แก้วแล้วเลี่ยงเครื่องดื่มหวานจัด จะช่วยให้นอนหลับดีขึ้นคืนนี้ด้วยนะ` }
        ],
        afternoon_sodium_flush: [
            { id: "af_na_1", title: "🧂 โซเดียมสูงนิดนึง ดื่มน้ำช่วยขับนะ", body: `${pName}วันนี้โซเดียมสะสม ${sumSodium}mg แล้ว แวะดื่มน้ำเปล่าเพิ่มอีก 1–2 แก้ว (ตอนนี้ ${waterG}/${waterT} แก้ว) ช่วยลดอาการบวมน้ำครับ` },
            { id: "af_na_2", title: "💧 เตือนจิบน้ำล้างโซเดียมรอบบ่าย", body: `${pName}ยอดโซเดียมอยู่ที่ ${sumSodium}mg (เกณฑ์ WHO ≤ 2,000mg) ดื่มน้ำเพิ่ม + เย็นนี้เลี่ยงน้ำซุปจะดีมากๆ เลย` },
            { id: "af_na_3", title: "⚖️ ปรับสมดุลโซเดียมช่วงบ่าย", body: `${pName}จิบน้ำเปล่าเพิ่มสักแก้วตอนนี้ เพื่อช่วยไตทำงานสบายขึ้นและไม่บวมน้ำพรุ่งนี้เช้านะครับ` }
        ],
        afternoon_supplements_nudge: [
            { id: "af_sup_1", title: "💊 อย่าลืมวิตามินประจำวันนะ", body: `${pName}วันนี้ยังเหลือวิตามินอีก ${ctx.remainingSupps} รายการที่ไม่ได้ติ๊ก (เช่น ${suppName}) แตะไปเช็กได้เลยครับ` },
            { id: "af_sup_2", title: "✨ เตือนทานวิตามินครบวัน", body: `${pName}บันทึกวิตามินไปแล้ว ${ctx.takenSupps}/${ctx.totalSupps} รายการ เหลือ ${suppName} อีกนิดเดียวจะครบแล้วนะ` },
            { id: "af_sup_3", title: "🧴 เช็กลิสต์อาหารเสริมช่วงบ่าย", body: `${pName}ถ้าทาน ${suppName} แล้ว แวะแตะติ๊กเก็บคะแนนสมดุลสุขภาพวันนี้กันครับ` }
        ],
        dinner_logged_overcal_empathy: [
            { id: "dn_ov_1", title: "💛 วันนี้เกินเป้านิดหน่อย ไม่เป็นไรนะ", body: `${pName}ทานไป ${sumCal} kcal (เกินเป้า ${overCal} kcal) ลองเดินย่อยเบาๆ 15–20 นาทีและจิบน้ำเพิ่ม พรุ่งนี้ค่อยเริ่มใหม่อย่างสบายใจครับ` },
            { id: "dn_ov_2", title: "🌿 วันหลุดบ้างคือเรื่องปกติของคนมีวินัย", body: `${pName}แค่กล้าบันทึกครบทุกมื้อก็เก่งมากแล้ว! ยอดวันนี้ ${sumCal}/${targetCal} kcal แตะดูสรุปเพื่อวางแผนพรุ่งนี้กัน` },
            { id: "dn_ov_3", title: "🚶 ปิดวันแบบเบาใจไม่กดดัน", body: `${pName}วันนี้เกินไป ${overCal} kcal ลองยืดเหยียดหรือเดินสบายๆ หลังอาหารและเข้านอนไวขึ้น จะช่วยฟื้นฟูร่างกายได้ดีเลยนะ` }
        ],
        dinner_logged_sodium_flush: [
            { id: "dn_na_1", title: "🧂 เตือนดื่มน้ำหลังมื้อเย็น", body: `${pName}บันทึกเย็นแล้ว แต่วันนี้โซเดียมรวม ${sumSodium}mg (เกิน 2,000mg) จิบน้ำเปล่าอีก 1–2 แก้วก่อนค่ำช่วยลดบวมพรุ่งนี้เช้าครับ` },
            { id: "dn_na_2", title: "💧 ปิดท้ายมื้อเย็นด้วยน้ำเปล่า", body: `${pName}โซเดียมวันนี้ ${sumSodium}mg ลองลดของเค็มช่วงดึกและดื่มน้ำเพิ่ม (ตอนนี้ ${waterG}/${waterT} แก้ว) นะครับ` },
            { id: "dn_na_3", title: "🌙 คืนนี้ดูแลไตและลดบวมกัน", body: `${pName}บันทึกครบแล้วเก่งมาก! แนะนำจิบน้ำอีกนิดเพื่อช่วยขับโซเดียมส่วนเกิน ${sumSodium}mg ของวันนี้ครับ` }
        ],
        dinner_overcal_gentle: [
            { id: "dn_ovg_1", title: "🌿 มื้อเย็นนี้เน้นเบาๆ ย่อยง่ายนะ", body: `${pName}วันนี้ทานไปแล้ว ${sumCal}/${targetCal} kcal (เกินเป้า ${overCal} kcal) ถ้าหิวมื้อเย็นเลือกผักต้มหรือโปรตีนเบาๆ แล้วดูสรุปวันกันครับ` },
            { id: "dn_ovg_2", title: "💛 ไม่ต้องเครียด แค่ปรับมื้อเย็นให้น้อยลง", body: `${pName}ยอดตอนนี้เกินไป ${overCal} kcal แนะเลี่ยงของทอด/น้ำหวานเย็นนี้ แล้วเดินย่อยสัก 20 นาทีนะครับ` },
            { id: "dn_ovg_3", title: "📊 เช็กยอดก่อนทานมื้อเย็น", body: `${pName}วันนี้แตะ ${sumCal} kcal แล้ว ลองเลือกเมนูแคลต่ำหรือจิบน้ำเปล่าก่อนทาน จะช่วยคุมได้ง่ายขึ้นครับ` }
        ],
        dinner_low_sodium_coach: [
            { id: "dn_ls_1", title: "🍲 เย็นนี้แนะนำเมนูโซเดียมต่ำ", body: `${pName}วันนี้โซเดียมสะสม ${sumSodium}mg แล้ว เย็นนี้เหลือ ${calLeft} kcal แนะ "${menuName}" (${menuCal} kcal • P:${menuP}g) เลี่ยงน้ำซุป/น้ำจิ้มนะ!` },
            { id: "dn_ls_2", title: "🥗 ปิดมื้อเย็นแบบไม่บวมน้ำ", body: `${pName}โซเดียมเกินเกณฑ์ WHO แล้ว (${sumSodium}mg) ลองเลือกเมนูรสธรรมชาติอย่าง "${menuName}" (~${menuCal} kcal) จะพอดีมากๆ` },
            { id: "dn_ls_3", title: "💧 เย็นนี้เบาเค็ม ดื่มน้ำเพิ่ม", body: `${pName}เหลือโควตา ${calLeft} kcal • โปรตีนอีก ${remP}g เลือกเมนูโซเดียมต่ำและจิบน้ำตามช่วยลดบวมได้ดีครับ` }
        ],
        dinner_protein_menu_coach: [
            { id: "dn_pm_1", title: "🍲 แนะเมนูมื้อเย็นปิดเป้าพอดีเป๊ะ!", body: `${pName}เย็นนี้เหลือ ${calLeft} kcal • โปรตีนขาด ${remP}g แนะนำ "${menuName}" (~${menuCal} kcal • โปรตีน ${menuP}g) อิ่มสบายท้อง!` },
            { id: "dn_pm_2", title: "💪 โค้ชเลือกเมนูเย็นให้แล้ววันนี้", body: `${pName}อยากปิดเป้าโปรตีนอีก ${remP}g ในงบ ${calLeft} kcal ลองจัด "${menuName}" (${menuCal} kcal • P:${menuP}g) ได้เลยครับ` },
            { id: "dn_pm_3", title: "🥑 มื้อเย็นวันนี้ทานอะไรดี?", body: `${pName}โควตาเหลือ ${calLeft} kcal โปรตีนยังขาด ${remP}g แนะนำ "${menuName}" (P:${menuP}g) ปิดจ็อบวันสวยๆ เลย` }
        ],
        dinner_light_closing: [
            { id: "dn_lt_1", title: "🥗 มื้อเย็นนี้เหลือโควตาเบาๆ", body: `${pName}ตอนนี้เหลือ ${calLeft} kcal (โปรตีนอีก ${remP}g) เลือกเมนูเบาๆ ย่อยง่ายอย่าง "${menuName}" หรือไข่ต้ม+ผักสดก็หลับสบายเลย` },
            { id: "dn_lt_2", title: "🌙 ปิดวันแบบพอดิบพอดี", body: `${pName}วันนี้คุมพลังงานเก่งมาก! เหลืออีกแค่ ${calLeft} kcal ทานมื้อเย็นเบาๆ แล้วถ่ายรูปบันทึกไว้ได้เลยครับ` },
            { id: "dn_lt_3", title: "✨ อีกนิดเดียวจะเข้าเป้าสมบูรณ์แบบ", body: `${pName}งบมื้อเย็นเหลือ ${calLeft} kcal เลือกโปรตีนย่อยง่ายคู่ผักใบเขียว ช่วยซ่อมแซมกล้ามเนื้อตอนหลับได้ดีเลย` }
        ],
        dinner_remaining_budget: [
            { id: "dn_rem_1", title: "🥗 สรุปงบมื้อเย็นของคุณวันนี้", body: `${pName}ยังเหลือ ${calLeft} kcal • โปรตีนอีก ${remP}g ปิดจ็อบมื้อเย็นวันนี้แล้วแตะถ่ายรูปบันทึกได้เลยครับ` },
            { id: "dn_rem_2", title: "🍲 มื้อเย็นทานอะไรเอ่ย?", body: `${pName}วันนี้ทานไปแล้ว ${sumCal}/${targetCal} kcal เหลือโควตา ${calLeft} kcal เลือกเมนูอร่อยมีประโยชน์แล้วจดไว้นะ` },
            { id: "dn_rem_3", title: "🥑 มาปิดจ็อบมื้อเย็นกันเถอะ", body: `${pName}โปรตีนสะสมวันนี้ ${sumP}/${targetP}g แล้ว แวะบันทึกมื้อเย็นเพื่ออัปเดตสรุปประจำวันครับ` }
        ],
        evening_protein_topup: [
            { id: "ev_pt_1", title: "💪 อีกนิดเดียวโปรตีนจะครบเป้า!", body: `${pName}วันนี้โปรตีนขาดอีก ${remP}g (เหลือ ${calLeft} kcal) ลองเติม "${menuName}" (~${menuCal} kcal • P:${menuP}g) ก่อนนอนครับ` },
            { id: "ev_pt_2", title: "🥛 ปิดยอดโปรตีนก่อนเข้านอน", body: `${pName}ตอนนี้โปรตีนได้ ${sumP}/${targetP}g แล้ว เติมของว่างโปรตีนสูงอย่าง "${menuName}" สักนิดกล้ามเนื้อฟื้นตัวเต็มที่เลย` },
            { id: "ev_pt_3", title: "✨ เก็บโปรตีนโค้งสุดท้าย", body: `${pName}เหลือโควตาอีก ${calLeft} kcal และโปรตีน ${remP}g แตะค้นหาของว่างโปรตีนสูงปิดเป้าวันสวยๆ กัน` }
        ],
        evening_supplements_check: [
            { id: "ev_sup_1", title: "💊 เช็กวิตามินก่อนเข้านอน", body: `${pName}บันทึกอาหารวันนี้ครบแล้ว เยี่ยมมาก! เหลือแค่วิตามินอีก ${ctx.remainingSupps} รายการ (${suppName}) แวะติ๊กให้ครบกันครับ` },
            { id: "ev_sup_2", title: "🌙 ปิดจ็อบสุขภาพก่อนนอน", body: `${pName}วันนี้ทานอาหารไป ${sumCal} kcal แล้ว อย่าลืมทาน ${suppName} และติ๊กเช็กลิสต์ให้ครบนะครับ` },
            { id: "ev_sup_3", title: "✨ เหลือวิตามินอีกนิดเดียวครบ 100%", body: `${pName}บันทึกวิตามินไปแล้ว ${ctx.takenSupps}/${ctx.totalSupps} รายการ เก็บให้ครบก่อนนอนจะได้คะแนนสมดุลเต็มครับ` }
        ],
        streak_rescue_urgent: [
            { id: "st_urg_1", title: `🔥 ไฟสตรีค ${ctx.verifiedStreak} วันกำลังจะดับ!`, body: `${pName}วันนี้ยังไม่บันทึกมื้ออาหารเลย ถ่ายรูปอาหาร 3 วิเพื่อรักษาไฟ ${ctx.verifiedStreak} วันไว้${shieldHint}${petHint}` },
            { id: "st_urg_2", title: `⚠️ เซฟสถิติต่อเนื่อง ${ctx.verifiedStreak} วันคืนนี้!`, body: `${pName}เสียดายแย่ถ้าไฟ ${ctx.verifiedStreak} วันขาดคืนนี้ แวะบันทึกสัก 1 รายการก่อนเที่ยงคืนนะ${petHint}` },
            { id: "st_urg_3", title: `🛡️ ปกป้องไฟสตรีค ${ctx.verifiedStreak} วัน`, body: `${pName}เหลือเวลาอีกไม่กี่ชั่วโมง${shieldHint} เข้ามาจดมื้ออาหารวันนี้ต่อยอดวินัยกันครับ!` }
        ],
        evening_zero_logs: [
            { id: "ev_0_1", title: "🌙 วันนี้ยุ่งอยู่ใช่มั้ย? แวะจดสักมื้อนะ", body: `${pName}ยังไม่เห็นรายการอาหารวันนี้เลย ใช้ AI ถ่ายรูปหรือพิมพ์สั้นๆ 3 วิก็เก็บสถิติวันได้แล้วครับ${petHint}` },
            { id: "ev_0_2", title: "📝 เริ่มเก็บสตรีคต่อเนื่องวันนี้กัน", body: `${pName}แค่บันทึกอาหารอย่างน้อย 1 รายการคืนนี้ ก็เริ่มสะสมไฟสตรีคและดูแลคู่หูได้ทันทีครับ!` },
            { id: "ev_0_3", title: "✨ ปิดวันด้วยการจดสั้นๆ 1 รายการ", body: `${pName}ไม่จำเป็นต้องเป๊ะทุกวัน แค่แวะบันทึกมื้อเย็นก็ถือว่าชนะใจตัวเองแล้วครับ` }
        ],
        reengage_gentle: [
            { id: "re_1", title: "🥑 คิดถึงนะ! พร้อมเมื่อไหร่ก็กลับมาได้เสมอ", body: `${pName}พักไปหลายวันไม่เป็นไรเลย วันนี้ลองกลับมาบันทึกสั้นๆ แค่ 1 มื้อเพื่อเริ่มจังหวะใหม่แบบสบายๆ กันครับ` },
            { id: "re_2", title: "💛 ส่งกำลังใจจาก NovaFit Pro", body: `${pName}สุขภาพดีเริ่มใหม่ได้ทุกวัน แวะเปิดแอปดูเป้าหมายของคุณหรือถ่ายรูปมื้ออร่อยได้เลยนะ` },
            { id: "re_3", title: "🌱 ค่อยๆ เริ่มวันใหม่ไปด้วยกัน", body: `${pName}ไม่ต้องรีบเป๊ะ แค่จิบน้ำหรือจดมื้ออาหารง่ายๆ 1 อย่างวันนี้ก็เป็นจุดเริ่มต้นที่ดีแล้วครับ` }
        ]
    };

    return POOLS[condition] || [];
}

/**
 * Evaluates a single device/user for a given push slot.
 * Returns { skip: true, reason } OR { skip: false, condition, templateId, title, body, action, meal, url, tag, nextSmartState }.
 */
function evaluateSmartPushForDevice(slotKey, ctx, options = {}) {
    const todayStr = options.todayStr || "";
    const maxDaily = Number(options.maxDailyPerDevice) > 0 ? Number(options.maxDailyPerDevice) : 4;
    const rng = typeof options.rng === "function" ? options.rng : Math.random;
    const rawState = (options.deviceSmartState && typeof options.deviceSmartState === "object")
        ? options.deviceSmartState
        : {};

    const isSameDay = rawState.date === todayStr;
    const sentCount = isSameDay ? (Number(rawState.sentCount) || 0) : 0;
    const sentSlots = isSameDay && Array.isArray(rawState.sentSlots) ? [...rawState.sentSlots] : [];
    const recentTemplateIds = Array.isArray(rawState.recentTemplateIds) ? [...rawState.recentTemplateIds] : [];
    const lastReengageDate = rawState.lastReengageDate || null;

    if (sentCount >= maxDaily) {
        return { skip: true, reason: "daily_cap_reached" };
    }

    // Adaptive inactivity guard (>= 4 days with no meal logs)
    const isInactive = ctx.daysSinceLastLog !== null && ctx.daysSinceLastLog >= 4;
    if (isInactive && slotKey !== "streak_saver") {
        return { skip: true, reason: "inactive_fatigue_guard" };
    }

    let condition = null;
    let action = "today";
    let meal = null;
    let menu = null;
    let customOverride = null;

    if (slotKey === "breakfast") {
        if (ctx.isFasting && ctx.fastingRemainingMins > 45) {
            condition = "breakfast_fasting_support";
            action = "fasting";
        } else if (ctx.hasBreakfast && ctx.overSugar) {
            condition = "breakfast_logged_sugar_watch";
            action = "today";
        } else if (ctx.hasBreakfast) {
            return { skip: true, reason: "already_logged_breakfast" };
        } else if (ctx.isPeriodDueSoon || ctx.isOnPeriod) {
            condition = "breakfast_period_care";
            action = "period";
        } else if (ctx.sleep === "low") {
            condition = "breakfast_low_sleep";
            action = "ai_snap";
            meal = "breakfast";
        } else if (ctx.dayType === "rest") {
            condition = "breakfast_missing_rest";
            action = "ai_snap";
            meal = "breakfast";
        } else {
            condition = "breakfast_missing_training";
            action = "ai_snap";
            meal = "breakfast";
        }
    } else if (slotKey === "lunch") {
        if (ctx.isFasting && (ctx.isNearFastComplete || ctx.isFastCompleted)) {
            condition = "lunch_if_break_fast";
            action = "fasting";
        } else if (ctx.hasLunch && (ctx.overSugar || ctx.overSodium)) {
            condition = "lunch_logged_micro_guard";
            action = "today";
        } else if (ctx.hasLunch) {
            return { skip: true, reason: "already_logged_lunch" };
        } else if (!ctx.hasBreakfast) {
            condition = "lunch_first_meal";
            action = "ai_snap";
            meal = "lunch";
        } else if (ctx.highSugar) {
            condition = "lunch_sugar_guard";
            action = "ai_snap";
            meal = "lunch";
        } else {
            condition = "lunch_remaining_budget";
            action = "ai_snap";
            meal = "lunch";
        }
    } else if (slotKey === "hydration_behavior") {
        const hConf = (options.hydrationConfig && typeof options.hydrationConfig === "object")
            ? options.hydrationConfig
            : {};
        const thresholdPct = Number(hConf.thresholdPct) > 0 ? Number(hConf.thresholdPct) : 50;
        const criticalThreshold = Number(hConf.criticalThreshold) > 0 ? Number(hConf.criticalThreshold) : 25;

        if (ctx.waterPct >= thresholdPct) {
            return { skip: true, reason: "hydration_healthy_skip" };
        }
        const isCritical = ctx.waterPct < criticalThreshold;
        condition = isCritical ? "hydration_critical" : "hydration_moderate";
        action = "water";

        // Respect Admin's custom hydration pools when configured, enriched with real user stats
        const adminPool = isCritical ? hConf.criticalMsgs : hConf.moderateMsgs;
        if (Array.isArray(adminPool) && adminPool.length > 0 && options.preferAdminHydrationPool) {
            const wrapped = adminPool.map((msg, idx) => {
                let body = interpolateText(msg, {
                    name: ctx.firstName || "คุณ",
                    waterGlasses: ctx.waterGlasses,
                    waterTargetGlasses: ctx.waterTargetGlasses,
                    remWaterGlasses: ctx.remWaterGlasses,
                    waterPct: ctx.waterPct
                });
                const hasStats = /\d+\/\d+|แก้ว|%/.test(body);
                if (!hasStats) {
                    body = `${body} (ตอนนี้ ${ctx.waterGlasses}/${ctx.waterTargetGlasses} แก้ว)`;
                }
                return {
                    id: `hy_adm_${isCritical ? "cr" : "md"}_${idx}`,
                    title: isCritical ? "💧 บ่ายนี้ร่างกายต้องการน้ำ!" : "🥤 เติมความสดชื่นอีกนิด!",
                    body: ctx.namePrefix && !body.includes(ctx.firstName) ? `${ctx.namePrefix}${body}` : body
                };
            });
            customOverride = wrapped;
        }
    } else if (slotKey === "hydration_weigh") {
        const alreadySentHydrationToday = sentSlots.includes("hydration_behavior");
        if (ctx.sleep === "low") {
            condition = "afternoon_sleep_craving_guard";
            action = "water";
        } else if (ctx.overSodium || ctx.highSodium) {
            condition = "afternoon_sodium_flush";
            action = "water";
        } else if (ctx.remainingSupps > 0 && ctx.totalSupps > 0) {
            condition = "afternoon_supplements_nudge";
            action = "supplements";
        } else if (!alreadySentHydrationToday && ctx.waterPct < 50) {
            condition = "hydration_moderate";
            action = "water";
        } else {
            return { skip: true, reason: "afternoon_healthy_skip" };
        }
    } else if (slotKey === "dinner") {
        if (ctx.hasDinner && ctx.isOverCal) {
            condition = "dinner_logged_overcal_empathy";
            action = "daily_report";
        } else if (ctx.hasDinner && ctx.overSodium) {
            condition = "dinner_logged_sodium_flush";
            action = "water";
        } else if (ctx.hasDinner) {
            return { skip: true, reason: "already_logged_dinner" };
        } else if (ctx.isOverCal) {
            condition = "dinner_overcal_gentle";
            action = "daily_report";
        } else if (ctx.overSodium) {
            condition = "dinner_low_sodium_coach";
            action = "ai_snap";
            meal = "dinner";
            menu = pickSmartMenuSuggestion(ctx, { snack: false });
        } else if (ctx.remP >= 35 && ctx.remCal >= 250) {
            condition = "dinner_protein_menu_coach";
            action = "ai_snap";
            meal = "dinner";
            menu = pickSmartMenuSuggestion(ctx, { snack: false });
        } else if (ctx.remCal > 0 && ctx.remCal < 350) {
            condition = "dinner_light_closing";
            action = "ai_snap";
            meal = "dinner";
            menu = pickSmartMenuSuggestion(ctx, { snack: false });
        } else {
            condition = "dinner_remaining_budget";
            action = "ai_snap";
            meal = "dinner";
        }
    } else if (slotKey === "streak_saver") {
        if (ctx.mealsCount > 0 && ctx.remP >= 25 && ctx.remCal >= 150 && !ctx.hasSnack) {
            condition = "evening_protein_topup";
            action = "food_search";
            meal = "snack";
            menu = pickSmartMenuSuggestion(ctx, { snack: true });
        } else if (ctx.mealsCount > 0 && ctx.remainingSupps > 0 && ctx.totalSupps > 0) {
            condition = "evening_supplements_check";
            action = "supplements";
        } else if (ctx.mealsCount > 0) {
            return { skip: true, reason: "already_active_today" };
        } else if (isInactive) {
            const daysSinceReengage = lastReengageDate ? diffDaysIso(todayStr, lastReengageDate) : null;
            if (daysSinceReengage !== null && daysSinceReengage < 3) {
                return { skip: true, reason: "reengage_cooldown" };
            }
            condition = "reengage_gentle";
            action = "ai_snap";
        } else if (ctx.verifiedStreak >= 2) {
            condition = "streak_rescue_urgent";
            action = "ai_snap";
        } else {
            condition = "evening_zero_logs";
            action = "ai_snap";
        }
    } else {
        return { skip: true, reason: "unsupported_slot" };
    }

    const pool = customOverride || getConditionTemplates(condition, ctx, menu);
    const chosen = pickLruTemplate(pool, recentTemplateIds, rng);
    if (!chosen) {
        return { skip: true, reason: "no_template_available" };
    }

    const url = buildDeepLinkUrl(action, meal);
    const tag = slotKey === "hydration_behavior"
        ? `novafit-hydration-${todayStr}`
        : `novafit-smart-${slotKey}-${todayStr}`;

    const nextRecent = [...recentTemplateIds.filter((id) => id !== chosen.id), chosen.id].slice(-12);
    const nextSentSlots = sentSlots.includes(slotKey) ? sentSlots : [...sentSlots, slotKey];
    const nextSmartState = {
        date: todayStr,
        sentCount: sentCount + 1,
        sentSlots: nextSentSlots,
        recentTemplateIds: nextRecent,
        lastCondition: condition,
        lastReengageDate: condition === "reengage_gentle" ? todayStr : lastReengageDate
    };

    return {
        skip: false,
        condition,
        templateId: chosen.id,
        title: chosen.title,
        body: chosen.body,
        action,
        meal: meal || null,
        url,
        tag,
        nextSmartState
    };
}

module.exports = {
    PET_NICKNAMES,
    THAI_MENU_CATALOG,
    normalizeSlotPreferenceAllowed,
    calculateUserTargets,
    calculateVerifiedStreak,
    buildUserNutritionContext,
    pickSmartMenuSuggestion,
    pickLruTemplate,
    buildDeepLinkUrl,
    evaluateSmartPushForDevice
};
