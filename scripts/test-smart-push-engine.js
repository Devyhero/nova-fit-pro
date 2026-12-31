#!/usr/bin/env node
"use strict";

/**
 * NovaFit Pro - Unit Tests & Live Read-Only Dry-Run Preview for Phase 1 Smart Push Engine
 * Usage:
 *   node scripts/test-smart-push-engine.js               (deterministic unit tests)
 *   node scripts/test-smart-push-engine.js --dry-run-live (unit tests + read-only Firestore preview)
 */

const assert = require("assert");
const {
    normalizeSlotPreferenceAllowed,
    calculateUserTargets,
    calculateVerifiedStreak,
    buildUserNutritionContext,
    pickSmartMenuSuggestion,
    pickLruTemplate,
    buildDeepLinkUrl,
    evaluateSmartPushForDevice
} = require("../functions/smart-push-engine");

const TODAY = "2026-12-31";
const NOW_MS = Date.parse("2026-12-31T12:00:00+07:00");
const fixedRng = () => 0;

let passed = 0;
function test(name, fn) {
    try {
        fn();
        passed++;
        console.log(`\x1b[32m✔ PASS:\x1b[0m ${name}`);
    } catch (err) {
        console.error(`\x1b[31m✖ FAIL:\x1b[0m ${name}`);
        console.error("  ", err.message || err);
        process.exitCode = 1;
    }
}

console.log("========================================");
console.log("🧠 Testing Smart Push Engine (Phase 1)");
console.log("========================================");

test("normalizeSlotPreferenceAllowed maps streak_saver ↔ streakSaver & hydration_weigh ↔ hydration", () => {
    assert.strictEqual(normalizeSlotPreferenceAllowed({ streakSaver: false }, "streak_saver"), false);
    assert.strictEqual(normalizeSlotPreferenceAllowed({ streak_saver: false }, "streakSaver"), false);
    assert.strictEqual(normalizeSlotPreferenceAllowed({ hydration: false }, "hydration_weigh"), false);
    assert.strictEqual(normalizeSlotPreferenceAllowed({ hydration: false }, "hydration_behavior"), false);
    assert.strictEqual(normalizeSlotPreferenceAllowed({ hydration_weigh: false }, "hydration"), false);
    assert.strictEqual(normalizeSlotPreferenceAllowed({ breakfast: false }, "breakfast"), false);
    assert.strictEqual(normalizeSlotPreferenceAllowed({ breakfast: false }, "lunch"), true);
    assert.strictEqual(normalizeSlotPreferenceAllowed({}, "dinner"), true);
    assert.strictEqual(normalizeSlotPreferenceAllowed(null, "streak_saver"), true);
});

test("calculateUserTargets mirrors app.js Smart Protein Cap, Rest Day carbs & water target", () => {
    const baseState = {
        profile: {
            gender: "male",
            age: 33,
            weight: 68,
            height: 178,
            activity: 1.55,
            goalDiff: -12,
            smartProteinCap: true,
            macros: { p: 35, c: 40, f: 25 }
        },
        dayTypeByDate: { [TODAY]: "training" }
    };
    const tr = calculateUserTargets(baseState, TODAY);
    assert.strictEqual(tr.proteinCapped, true);
    assert.strictEqual(tr.pGram, 150);
    assert.strictEqual(tr.dayType, "training");
    assert.strictEqual(tr.waterTargetGlasses, 11);
    assert.strictEqual(tr.waterTargetMl, 2750);

    const restState = { ...baseState, dayTypeByDate: { [TODAY]: "rest" } };
    const rest = calculateUserTargets(restState, TODAY);
    assert.strictEqual(rest.dayType, "rest");
    assert.strictEqual(rest.pGram, tr.pGram);
    assert.ok(rest.cGram < tr.cGram, "Rest day carbs should drop ~15%");
    assert.ok(rest.targetCal < tr.targetCal, "Rest day calories should drop accordingly");
});

test("calculateVerifiedStreak counts logged meals and frozen dates consecutively", () => {
    const logs = {
        "2026-12-30": [{ name: "ข้าวไข่เจียว" }],
        "2026-12-28": [{ name: "สลัดไก่" }]
    };
    const freeze = { frozenDates: ["2026-12-29"] };
    assert.strictEqual(calculateVerifiedStreak(logs, freeze, TODAY), 3);

    const withToday = { ...logs, [TODAY]: [{ name: "อกไก่" }] };
    assert.strictEqual(calculateVerifiedStreak(withToday, freeze, TODAY), 4);
});

test("breakfast conditions: IF fasting, logged skip, sugar watch, period care, low sleep, rest vs training", () => {
    const makeCtx = (statePatch, profilePatch = {}) => buildUserNutritionContext({
        displayName: "Benz Nova",
        state: {
            profile: { gender: "male", age: 30, weight: 68, height: 175, activity: 1.55, goalDiff: 0, macros: { p: 30, c: 40, f: 30 }, ...profilePatch },
            logsByDate: {},
            ...statePatch
        }
    }, {}, TODAY, NOW_MS);

    // 1. IF fasting (>45 mins remaining)
    const rIf = evaluateSmartPushForDevice("breakfast", makeCtx({
        fasting: { isFasting: true, plan: "16:8", targetHours: 16, startTime: NOW_MS - 12 * 3600000 }
    }), { todayStr: TODAY, rng: fixedRng });
    assert.strictEqual(rIf.skip, false);
    assert.strictEqual(rIf.condition, "breakfast_fasting_support");
    assert.strictEqual(rIf.url, "./?action=fasting");

    // 2. Already logged breakfast -> smart skip
    const rSkip = evaluateSmartPushForDevice("breakfast", makeCtx({
        logsByDate: { [TODAY]: [{ name: "ไข่ต้ม", meal: "breakfast", cal: 150, p: 12, c: 1, f: 10, sugar: 0, sodium: 100 }] }
    }), { todayStr: TODAY, rng: fixedRng });
    assert.strictEqual(rSkip.skip, true);
    assert.strictEqual(rSkip.reason, "already_logged_breakfast");

    // 3. Logged breakfast + over sugar (>24g) -> sugar watch
    const rSug = evaluateSmartPushForDevice("breakfast", makeCtx({
        logsByDate: { [TODAY]: [{ name: "ชานมหวาน", meal: "breakfast", cal: 350, p: 4, c: 55, f: 12, sugar: 36, sodium: 80 }] }
    }), { todayStr: TODAY, rng: fixedRng });
    assert.strictEqual(rSug.condition, "breakfast_logged_sugar_watch");
    assert.ok(rSug.body.includes("36g"));

    // 4. Female period due soon
    const rPer = evaluateSmartPushForDevice("breakfast", makeCtx({
        periodTracker: { cycleLength: 28, periodDuration: 5, lastPeriodStart: "2026-12-04", notificationsEnabled: true }
    }, { gender: "female", weight: 52, height: 160 }), { todayStr: TODAY, rng: fixedRng });
    assert.strictEqual(rPer.condition, "breakfast_period_care");
    assert.strictEqual(rPer.url, "./?action=period");

    // 5. Low sleep check-in
    const rSlp = evaluateSmartPushForDevice("breakfast", makeCtx({
        checkInByDate: { [TODAY]: { sleep: "low", energy: "low" } }
    }), { todayStr: TODAY, rng: fixedRng });
    assert.strictEqual(rSlp.condition, "breakfast_low_sleep");
    assert.strictEqual(rSlp.url, "./?action=ai_snap&meal=breakfast");

    // 6. Rest vs Training
    const rRest = evaluateSmartPushForDevice("breakfast", makeCtx({ dayTypeByDate: { [TODAY]: "rest" } }), { todayStr: TODAY, rng: fixedRng });
    assert.strictEqual(rRest.condition, "breakfast_missing_rest");
    const rTrain = evaluateSmartPushForDevice("breakfast", makeCtx({ dayTypeByDate: { [TODAY]: "training" } }), { todayStr: TODAY, rng: fixedRng });
    assert.strictEqual(rTrain.condition, "breakfast_missing_training");
});

test("lunch conditions: IF break-fast, logged skip, first meal, high sugar guard, remaining budget", () => {
    const makeCtx = (statePatch) => buildUserNutritionContext({
        displayName: "Gade",
        state: {
            profile: { gender: "female", age: 28, weight: 54, height: 162, activity: 1.375, goalDiff: -10, macros: { p: 30, c: 40, f: 30 } },
            logsByDate: {},
            ...statePatch
        }
    }, {}, TODAY, NOW_MS);

    const rIfDone = evaluateSmartPushForDevice("lunch", makeCtx({
        fasting: { isFasting: true, plan: "16:8", targetHours: 16, startTime: NOW_MS - 15.6 * 3600000 }
    }), { todayStr: TODAY, rng: fixedRng });
    assert.strictEqual(rIfDone.condition, "lunch_if_break_fast");
    assert.strictEqual(rIfDone.url, "./?action=fasting");

    const rSkip = evaluateSmartPushForDevice("lunch", makeCtx({
        logsByDate: { [TODAY]: [{ name: "สลัดอกไก่", meal: "lunch", cal: 320, p: 30, c: 12, f: 14, sugar: 3, sodium: 350 }] }
    }), { todayStr: TODAY, rng: fixedRng });
    assert.strictEqual(rSkip.skip, true);
    assert.strictEqual(rSkip.reason, "already_logged_lunch");

    const rFirst = evaluateSmartPushForDevice("lunch", makeCtx({ logsByDate: {} }), { todayStr: TODAY, rng: fixedRng });
    assert.strictEqual(rFirst.condition, "lunch_first_meal");

    const rSug = evaluateSmartPushForDevice("lunch", makeCtx({
        logsByDate: { [TODAY]: [{ name: "ขนมหวาน", meal: "breakfast", cal: 400, p: 5, c: 60, f: 14, sugar: 22, sodium: 100 }] }
    }), { todayStr: TODAY, rng: fixedRng });
    assert.strictEqual(rSug.condition, "lunch_sugar_guard");

    const rRem = evaluateSmartPushForDevice("lunch", makeCtx({
        logsByDate: { [TODAY]: [{ name: "ไข่ต้ม", meal: "breakfast", cal: 200, p: 16, c: 2, f: 13, sugar: 0, sodium: 180 }] }
    }), { todayStr: TODAY, rng: fixedRng });
    assert.strictEqual(rRem.condition, "lunch_remaining_budget");
    assert.ok(rRem.body.includes("Gade!"));
});

test("hydration_behavior & hydration_weigh: healthy skip, custom stats, anti-double-spam, sodium & supplements", () => {
    const baseDoc = {
        displayName: "Benz",
        state: {
            profile: { gender: "male", age: 33, weight: 68, height: 178, activity: 1.55, goalDiff: -12, macros: { p: 35, c: 40, f: 25 } },
            logsByDate: { [TODAY]: [{ name: "ก๋วยเตี๋ยว", meal: "lunch", cal: 450, p: 25, c: 55, f: 12, sugar: 5, sodium: 1200 }] },
            waterByDate: { [TODAY]: 6 } // 6/11 = 55%
        }
    };
    const healthyCtx = buildUserNutritionContext(baseDoc, {}, TODAY, NOW_MS);
    const rHealthy = evaluateSmartPushForDevice("hydration_behavior", healthyCtx, { todayStr: TODAY, hydrationConfig: { thresholdPct: 50, criticalThreshold: 25 }, rng: fixedRng });
    assert.strictEqual(rHealthy.skip, true);
    assert.strictEqual(rHealthy.reason, "hydration_healthy_skip");

    // Critical hydration (< 25%) with admin custom pool lacking numbers -> enriches with real water count
    const lowDoc = JSON.parse(JSON.stringify(baseDoc));
    lowDoc.state.waterByDate[TODAY] = 1; // 1/11 = 9%
    const lowCtx = buildUserNutritionContext(lowDoc, {}, TODAY, NOW_MS);
    const rCrit = evaluateSmartPushForDevice("hydration_behavior", lowCtx, {
        todayStr: TODAY,
        preferAdminHydrationPool: true,
        hydrationConfig: { thresholdPct: 50, criticalThreshold: 25, criticalMsgs: ["ลุกไปจิบน้ำหน่อยนะ"] },
        rng: fixedRng
    });
    assert.strictEqual(rCrit.condition, "hydration_critical");
    assert.ok(rCrit.body.includes("1/11 แก้ว"), "Expected enriched water stats in body: " + rCrit.body);
    assert.strictEqual(rCrit.url, "./?action=water");

    // Anti-double-spam: at 15:00 if 14:30 hydration_behavior already fired and no sleep/sodium/supp triggers -> skip!
    const rNoDup = evaluateSmartPushForDevice("hydration_weigh", lowCtx, {
        todayStr: TODAY,
        deviceSmartState: rCrit.nextSmartState,
        rng: fixedRng
    });
    assert.strictEqual(rNoDup.skip, true);
    assert.strictEqual(rNoDup.reason, "afternoon_healthy_skip");

    // High sodium triggers sodium flush even if hydration already fired
    const naDoc = JSON.parse(JSON.stringify(baseDoc));
    naDoc.state.logsByDate[TODAY][0].sodium = 2300;
    const naCtx = buildUserNutritionContext(naDoc, {}, TODAY, NOW_MS);
    const rNa = evaluateSmartPushForDevice("hydration_weigh", naCtx, { todayStr: TODAY, deviceSmartState: rCrit.nextSmartState, rng: fixedRng });
    assert.strictEqual(rNa.condition, "afternoon_sodium_flush");
    assert.ok(rNa.body.includes("2,300mg"));

    // Supplements nudge
    const suppDoc = JSON.parse(JSON.stringify(baseDoc));
    suppDoc.state.supplementList = [{ id: "s1", name: "Fish Oil" }, { id: "s2", name: "Vitamin D3" }];
    suppDoc.state.supplementsByDate = { [TODAY]: { s1: true } };
    const suppCtx = buildUserNutritionContext(suppDoc, {}, TODAY, NOW_MS);
    const rSupp = evaluateSmartPushForDevice("hydration_weigh", suppCtx, { todayStr: TODAY, deviceSmartState: rCrit.nextSmartState, rng: fixedRng });
    assert.strictEqual(rSupp.condition, "afternoon_supplements_nudge");
    assert.strictEqual(rSupp.url, "./?action=supplements");
    assert.ok(rSupp.body.includes("Vitamin D3"));
});

test("dinner conditions: protein menu matching, low-sodium filtering, overcal empathy & light closing", () => {
    const makeCtx = (logs, water = 4) => buildUserNutritionContext({
        displayName: "Benz",
        state: {
            profile: { gender: "male", age: 33, weight: 68, height: 178, activity: 1.55, goalDiff: -12, macros: { p: 35, c: 40, f: 25 } },
            logsByDate: { [TODAY]: logs },
            waterByDate: { [TODAY]: water }
        }
    }, {}, TODAY, NOW_MS);

    // 1. Protein gap >= 35 & cal >= 250 -> recommends real menu matching budget
    const ctxMenu = makeCtx([{ name: "ข้าวไข่เจียว", meal: "lunch", cal: 1125, p: 66, c: 120, f: 35, sugar: 5, sodium: 700 }]);
    const rMenu = evaluateSmartPushForDevice("dinner", ctxMenu, { todayStr: TODAY, rng: fixedRng });
    assert.strictEqual(rMenu.condition, "dinner_protein_menu_coach");
    assert.strictEqual(rMenu.url, "./?action=ai_snap&meal=dinner");
    assert.ok(rMenu.body.includes("84g"), "Should mention exact remaining protein 84g");

    // 2. Over sodium (>2000mg) -> picks strictly low-sodium menu
    const ctxNa = makeCtx([{ name: "บะหมี่หมูแดง", meal: "lunch", cal: 1100, p: 60, c: 120, f: 30, sugar: 4, sodium: 2400 }]);
    const menuNa = pickSmartMenuSuggestion(ctxNa, { snack: false });
    assert.strictEqual(menuNa.lowSodium, true);
    const rNa = evaluateSmartPushForDevice("dinner", ctxNa, { todayStr: TODAY, rng: fixedRng });
    assert.strictEqual(rNa.condition, "dinner_low_sodium_coach");

    // 3. Already logged dinner + overcal -> empathy
    const ctxOver = makeCtx([{ name: "บุฟเฟ่ต์", meal: "dinner", cal: 2800, p: 160, c: 250, f: 110, sugar: 10, sodium: 1500 }]);
    const rOver = evaluateSmartPushForDevice("dinner", ctxOver, { todayStr: TODAY, rng: fixedRng });
    assert.strictEqual(rOver.condition, "dinner_logged_overcal_empathy");
    assert.strictEqual(rOver.url, "./?action=daily_report");

    // 4. Light closing budget (<350 kcal remaining)
    const ctxLight = makeCtx([{ name: "ข้าวอกไก่", meal: "lunch", cal: 1980, p: 130, c: 220, f: 55, sugar: 4, sodium: 800 }]);
    const rLight = evaluateSmartPushForDevice("dinner", ctxLight, { todayStr: TODAY, rng: fixedRng });
    assert.strictEqual(rLight.condition, "dinner_light_closing");
});

test("streak_saver, adaptive inactivity guard, daily cap & LRU anti-repetition", () => {
    // Active today with protein gap -> protein top-up instead of nagging streak
    const activeDoc = {
        displayName: "Benz",
        state: {
            profile: { gender: "male", age: 33, weight: 68, height: 178, activity: 1.55, goalDiff: -12, macros: { p: 35, c: 40, f: 25 } },
            logsByDate: { [TODAY]: [{ name: "ข้าวมันไก่", meal: "lunch", cal: 1200, p: 80, c: 150, f: 40 }] }
        }
    };
    const rTop = evaluateSmartPushForDevice("streak_saver", buildUserNutritionContext(activeDoc, {}, TODAY, NOW_MS), { todayStr: TODAY, rng: fixedRng });
    assert.strictEqual(rTop.condition, "evening_protein_topup");
    assert.strictEqual(rTop.url, "./?action=food_search&meal=snack");

    // Zero meals today + 5-day streak + pet hint + shield count
    const zeroDoc = {
        displayName: "Benz",
        state: {
            profile: { gender: "male", age: 33, weight: 68, height: 178, activity: 1.55, goalDiff: -12, macros: { p: 35, c: 40, f: 25 } },
            streakFreeze: { shieldsRemaining: 1, frozenDates: [] },
            pet: { selectedPetId: "blaze", activeDays: 6, activeDates: ["a", "b", "c", "d", "e", "f"] },
            logsByDate: {
                "2026-12-30": [{ name: "a" }],
                "2026-12-29": [{ name: "b" }],
                "2026-12-28": [{ name: "c" }],
                "2026-12-27": [{ name: "d" }],
                "2026-12-26": [{ name: "e" }]
            }
        }
    };
    const rUrg = evaluateSmartPushForDevice("streak_saver", buildUserNutritionContext(zeroDoc, {}, TODAY, NOW_MS), { todayStr: TODAY, rng: fixedRng });
    assert.strictEqual(rUrg.condition, "streak_rescue_urgent");
    assert.ok(rUrg.title.includes("5 วัน"));
    assert.ok(rUrg.body.includes("Sparky"));
    assert.ok(rUrg.body.includes("1 อัน"));

    // Inactive >= 4 days -> fatigue guard skips routine slots; gentle re-engage respects 3-day cooldown
    const inactiveDoc = {
        displayName: "Nok",
        state: {
            profile: { gender: "female", age: 30, weight: 55, height: 162, activity: 1.375, goalDiff: 0, macros: { p: 30, c: 40, f: 30 } },
            logsByDate: { "2026-12-20": [{ name: "ข้าวต้ม" }] }
        }
    };
    const inCtx = buildUserNutritionContext(inactiveDoc, {}, TODAY, NOW_MS);
    assert.strictEqual(evaluateSmartPushForDevice("lunch", inCtx, { todayStr: TODAY }).skip, true);
    assert.strictEqual(evaluateSmartPushForDevice("lunch", inCtx, { todayStr: TODAY }).reason, "inactive_fatigue_guard");

    const rRe1 = evaluateSmartPushForDevice("streak_saver", inCtx, { todayStr: TODAY, rng: fixedRng });
    assert.strictEqual(rRe1.condition, "reengage_gentle");
    const rReCooldown = evaluateSmartPushForDevice("streak_saver", inCtx, {
        todayStr: TODAY,
        deviceSmartState: { date: "2026-12-30", sentCount: 0, lastReengageDate: "2026-12-30" }
    });
    assert.strictEqual(rReCooldown.skip, true);
    assert.strictEqual(rReCooldown.reason, "reengage_cooldown");

    // Daily Cap (4)
    const rCap = evaluateSmartPushForDevice("dinner", inCtx, {
        todayStr: TODAY,
        deviceSmartState: { date: TODAY, sentCount: 4, sentSlots: ["breakfast", "lunch", "hydration_behavior", "hydration_weigh"] }
    });
    assert.strictEqual(rCap.skip, true);
    assert.strictEqual(rCap.reason, "daily_cap_reached");

    // LRU anti-repetition
    const pool = [{ id: "a", body: "A" }, { id: "b", body: "B" }, { id: "c", body: "C" }];
    const pick1 = pickLruTemplate(pool, ["a", "b"], () => 0);
    assert.strictEqual(pick1.id, "c");
    const pick2 = pickLruTemplate(pool, ["b", "c", "a"], () => 0);
    assert.strictEqual(pick2.id, "b");

    // Deep-link URL builder
    assert.strictEqual(buildDeepLinkUrl("ai_snap", "dinner"), "./?action=ai_snap&meal=dinner");
    assert.strictEqual(buildDeepLinkUrl("water"), "./?action=water");
    assert.strictEqual(buildDeepLinkUrl(""), "./");
});

console.log(`========================================`);
console.log(`✅ Smart Push Unit Tests Passed: ${passed}/8`);
console.log(`========================================`);

if (process.argv.includes("--dry-run-live")) {
    const { execSync } = require("child_process");
    const https = require("https");

    function decodeVal(v) {
        if (!v || typeof v !== "object") return undefined;
        if ("stringValue" in v) return v.stringValue;
        if ("integerValue" in v) return intOrNum(v.integerValue);
        if ("doubleValue" in v) return Number(v.doubleValue);
        if ("booleanValue" in v) return v.booleanValue;
        if ("nullValue" in v) return null;
        if ("timestampValue" in v) return v.timestampValue;
        if ("arrayValue" in v) return (v.arrayValue.values || []).map(decodeVal);
        if ("mapValue" in v) {
            const out = {};
            const fields = v.mapValue.fields || {};
            Object.keys(fields).forEach((k) => { out[k] = decodeVal(fields[k]); });
            return out;
        }
        return v;
    }
    function intOrNum(s) {
        const n = Number(s);
        return Number.isSafeInteger(n) ? n : s;
    }
    function fsGetCollection(token, col) {
        return new Promise((resolve, reject) => {
            const req = https.request({
                hostname: "firestore.googleapis.com",
                path: `/v1/projects/fitmacro-pro-benz/databases/(default)/documents/${col}?pageSize=100`,
                headers: {
                    Authorization: `Bearer ${token}`,
                    "x-goog-user-project": "fitmacro-pro-benz"
                }
            }, (res) => {
                let data = "";
                res.on("data", (c) => { data += c; });
                res.on("end", () => {
                    try {
                        const json = JSON.parse(data);
                        const docs = (json.documents || []).map((d) => {
                            const id = d.name.split("/").pop();
                            const obj = {};
                            Object.keys(d.fields || {}).forEach((k) => { obj[k] = decodeVal(d.fields[k]); });
                            return { id, data: obj };
                        });
                        resolve(docs);
                    } catch (e) { reject(e); }
                });
            });
            req.on("error", reject);
            req.end();
        });
    }

    (async () => {
        console.log("\n========================================");
        console.log("🔍 LIVE READ-ONLY DRY-RUN PREVIEW (sends nothing)");
        console.log("========================================");
        const token = execSync("gcloud auth print-access-token", { encoding: "utf8" }).trim();
        const [users, guests, tokens] = await Promise.all([
            fsGetCollection(token, "users"),
            fsGetCollection(token, "guest_sessions"),
            fsGetCollection(token, "fcm_tokens")
        ]);
        const bkkParts = new Intl.DateTimeFormat("en-CA", {
            timeZone: "Asia/Bangkok",
            year: "numeric",
            month: "2-digit",
            day: "2-digit"
        }).formatToParts(new Date());
        const map = {};
        bkkParts.forEach((p) => { map[p.type] = p.value; });
        const liveToday = `${map.year}-${map.month}-${map.day}`;

        const userMap = new Map();
        users.forEach(({ id, data }) => {
            userMap.set(id, data);
            if (data.uid) userMap.set(data.uid, data);
            if (data.deviceId) userMap.set(data.deviceId, data);
        });
        guests.forEach(({ id, data }) => {
            if (!userMap.has(id)) userMap.set(id, data);
            if (data.deviceId && !userMap.has(data.deviceId)) userMap.set(data.deviceId, data);
        });

        const subscribed = tokens.filter(({ data }) => data && data.pushSubscription && data.pushSubscription.endpoint);
        console.log(`Date (BKK): ${liveToday} | Users: ${users.length} | Subscribed Devices: ${subscribed.length}\n`);

        for (const slotKey of ["breakfast", "lunch", "hydration_behavior", "hydration_weigh", "dinner", "streak_saver"]) {
            console.log(`--- Slot: ${slotKey} ---`);
            for (const { id, data: dev } of subscribed) {
                const uDoc = userMap.get(dev.userId) || userMap.get(dev.deviceId) || userMap.get(id) || null;
                const ctx = buildUserNutritionContext(uDoc, dev, liveToday, Date.now());
                const dec = evaluateSmartPushForDevice(slotKey, ctx, {
                    todayStr: liveToday,
                    hydrationConfig: { thresholdPct: 50, criticalThreshold: 25 },
                    deviceSmartState: dev.smartPushState || {}
                });
                const label = ctx.firstName || dev.userDisplayName || id.slice(0, 10);
                if (dec.skip) {
                    console.log(`  [SKIP] ${label}: ${dec.reason}`);
                } else {
                    console.log(`  [SEND] ${label} (${dec.condition} → ${dec.url}): ${dec.title} | ${dec.body}`);
                }
            }
            console.log("");
        }
    })().catch((err) => {
        console.error("Dry-run failed:", err.message);
        process.exitCode = 1;
    });
}
