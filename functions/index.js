const { onRequest } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const admin = require("firebase-admin");
const webpush = require("web-push");
const {
    normalizeSlotPreferenceAllowed,
    buildUserNutritionContext,
    evaluateSmartPushForDevice
} = require("./smart-push-engine");

admin.initializeApp();
const db = admin.firestore();

// VAPID Credentials for NovaFit Pro Web Push (Apple APNs & Google FCM)
const VAPID_PUBLIC_KEY = "BH7nccKTKkAp3vI6Da6DcZgviPRkCl4YFtY5nMewhH6hxDeewB8X6lfTHGMHqhimFZAxFtiDqu_LkbH1UpSd9kw";
const VAPID_PRIVATE_KEY = "HsOrDw3wdx0G9vYd0St_EBxZDHDaudR8aMzpqwmCjXM";

webpush.setVapidDetails(
    "mailto:benznova01@gmail.com",
    VAPID_PUBLIC_KEY,
    VAPID_PRIVATE_KEY
);

/**
 * Helper: Get accurate Bangkok (UTC+7) YYYY-MM-DD and HH:mm without UTC shift
 */
function getBangkokDateTime() {
    const now = new Date();
    const bkkParts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Bangkok",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false
    }).formatToParts(now);

    const map = {};
    bkkParts.forEach((p) => { map[p.type] = p.value; });
    const todayStr = `${map.year}-${map.month}-${map.day}`;
    const hours = parseInt(map.hour, 10) || 0;
    const minutes = parseInt(map.minute, 10) || 0;
    return {
        todayStr,
        hours,
        minutes,
        totalMinutes: hours * 60 + minutes
    };
}

/**
 * Helper: Loads users, guest_sessions, and fcm_tokens once per dispatch cycle
 * and indexes user/guest docs by docId, uid, and deviceId for fast O(1) lookups.
 */
async function loadPushEvaluationBundle() {
    const [usersSnap, guestsSnap, tokensSnap] = await Promise.all([
        db.collection("users").get(),
        db.collection("guest_sessions").get(),
        db.collection("fcm_tokens").get()
    ]);

    const userDocMap = new Map();
    const indexDoc = (docId, data) => {
        if (!data) return;
        userDocMap.set(docId, data);
        if (data.uid) userDocMap.set(data.uid, data);
        if (data.deviceId) userDocMap.set(data.deviceId, data);
    };

    usersSnap.forEach((d) => indexDoc(d.id, d.data()));
    guestsSnap.forEach((d) => {
        // Never overwrite an authenticated user doc with an old guest doc sharing the same deviceId
        const data = d.data();
        if (!data) return;
        if (!userDocMap.has(d.id)) userDocMap.set(d.id, data);
        if (data.deviceId && !userDocMap.has(data.deviceId)) userDocMap.set(data.deviceId, data);
    });

    const devices = [];
    tokensSnap.forEach((d) => devices.push({ id: d.id, data: d.data() }));

    return { userDocMap, devices };
}

/**
 * Shared Smart Slot Dispatcher: Evaluates each device individually using
 * smart-push-engine.js (zero AI token cost), supports dry-run previews,
 * enforces daily caps/anti-fatigue/LRU history, and attaches actionable deep-links.
 */
async function executeSmartSlotDispatch(slotKey, options = {}) {
    const todayStr = options.todayStr || getBangkokDateTime().todayStr;
    const nowEpochMs = options.nowEpochMs || Date.now();
    const dryRun = !!options.dryRun;
    const slotConfig = options.slotConfig || {};
    const hydrationConfig = options.hydrationConfig || {};
    const bundle = options.bundle || await loadPushEvaluationBundle();

    const sendPromises = [];
    const stateUpdates = [];
    const previews = [];
    const skipReasons = {};
    const conditionBreakdown = {};
    let skippedCount = 0;
    let skippedHealthy = 0;
    let criticalSent = 0;
    let moderateSent = 0;
    let iosCount = 0;
    let androidCount = 0;
    let otherCount = 0;

    const bumpSkip = (reason) => {
        skippedCount++;
        skipReasons[reason] = (skipReasons[reason] || 0) + 1;
        if (reason === "hydration_healthy_skip") skippedHealthy++;
    };

    for (const { id: tokenDocId, data: device } of bundle.devices) {
        if (!device || !device.pushSubscription || !device.pushSubscription.endpoint) continue;
        if (!normalizeSlotPreferenceAllowed(device.notificationPreferences, slotKey)) {
            bumpSkip("preference_disabled");
            continue;
        }

        let userDoc = null;
        if (device.userId && bundle.userDocMap.has(device.userId)) {
            userDoc = bundle.userDocMap.get(device.userId);
        } else if (device.deviceId && bundle.userDocMap.has(device.deviceId)) {
            userDoc = bundle.userDocMap.get(device.deviceId);
        } else if (bundle.userDocMap.has(tokenDocId)) {
            userDoc = bundle.userDocMap.get(tokenDocId);
        }

        const ctx = buildUserNutritionContext(userDoc, device, todayStr, nowEpochMs);
        const decision = evaluateSmartPushForDevice(slotKey, ctx, {
            slotConfig,
            hydrationConfig,
            preferAdminHydrationPool: slotKey === "hydration_behavior",
            deviceSmartState: device.smartPushState || {},
            todayStr,
            maxDailyPerDevice: Number(options.maxDailyPerDevice) || 4
        });

        if (decision.skip) {
            bumpSkip(decision.reason || "skipped");
            if (dryRun) {
                previews.push({
                    deviceId: tokenDocId,
                    userDisplayName: ctx.firstName || device.userDisplayName || "Guest",
                    skip: true,
                    reason: decision.reason
                });
            }
            continue;
        }

        conditionBreakdown[decision.condition] = (conditionBreakdown[decision.condition] || 0) + 1;
        if (decision.condition === "hydration_critical") criticalSent++;
        if (decision.condition === "hydration_moderate") moderateSent++;

        const platform = (device.platform || "").toLowerCase();
        if (platform.includes("ios") || platform.includes("apple") || platform.includes("iphone") || platform.includes("ipad")) {
            iosCount++;
        } else if (platform.includes("android")) {
            androidCount++;
        } else {
            otherCount++;
        }

        if (dryRun) {
            previews.push({
                deviceId: tokenDocId,
                userDisplayName: ctx.firstName || device.userDisplayName || "Guest",
                skip: false,
                condition: decision.condition,
                templateId: decision.templateId,
                title: decision.title,
                body: decision.body,
                url: decision.url
            });
            continue;
        }

        // Update in-memory copy so subsequent slots due in the same cron run see updated sentSlots/sentCount
        device.smartPushState = decision.nextSmartState;

        const payload = JSON.stringify({
            title: decision.title,
            body: decision.body,
            icon: "icon-192.png",
            badge: "favicon-32x32.png",
            vibrate: [120, 60, 120],
            tag: decision.tag,
            data: {
                url: decision.url,
                action: decision.action,
                meal: decision.meal,
                condition: decision.condition,
                timestamp: nowEpochMs
            }
        });

        const p = webpush.sendNotification(device.pushSubscription, payload)
            .then(() => {
                stateUpdates.push(
                    db.collection("fcm_tokens").doc(tokenDocId).set({
                        smartPushState: decision.nextSmartState
                    }, { merge: true }).catch(() => {})
                );
                return { success: true, id: tokenDocId };
            })
            .catch(async (err) => {
                if (err.statusCode === 410 || err.statusCode === 404) {
                    await db.collection("fcm_tokens").doc(tokenDocId).delete().catch(() => {});
                }
                return { success: false, id: tokenDocId, error: err.message };
            });
        sendPromises.push(p);
    }

    let delivered = 0;
    if (!dryRun) {
        const results = await Promise.allSettled(sendPromises);
        delivered = results.filter((r) => r.status === "fulfilled" && r.value.success).length;
        if (stateUpdates.length > 0) {
            await Promise.allSettled(stateUpdates);
        }
    }

    const totalTargeted = dryRun
        ? previews.filter((p) => !p.skip).length
        : sendPromises.length;

    const stats = {
        totalSubscribed: totalTargeted,
        totalTargeted,
        delivered: dryRun ? 0 : delivered,
        skippedCount,
        skippedHealthy,
        skipReasons,
        conditionBreakdown,
        criticalSent,
        moderateSent,
        ios: iosCount,
        android: androidCount,
        other: otherCount
    };
    if (dryRun) {
        stats.previews = previews;
    }
    return stats;
}

/**
 * Backward-compatible wrapper for Admin Dashboard's Personalized Hydration button.
 */
async function executePersonalizedHydrationDispatch(hConfigInput, todayStr, bundle) {
    return executeSmartSlotDispatch("hydration_behavior", {
        hydrationConfig: hConfigInput || {},
        todayStr,
        nowEpochMs: Date.now(),
        dryRun: false,
        bundle
    });
}

/**
 * Cloud Functions v2: Dispatches native Web Push notifications to all subscribed devices.
 * Invoked by Admin Dashboard (Manual Broadcast, Personalized Hydration & Instant Slot Testers).
 */
exports.sendPushBroadcast = onRequest({
    region: "asia-southeast1",
    cors: true
}, async (req, res) => {
    // Only allow POST
    if (req.method !== "POST") {
        return res.status(405).json({ error: "Method Not Allowed" });
    }

    const { title, body, audience, broadcastId, slot, type, hydrationConfig } = req.body || {};

    try {
        // Special Route: Per-user Personalized Hydration Dispatch
        if (type === "personalized_hydration") {
            const { todayStr } = getBangkokDateTime();
            let hConf = hydrationConfig;
            if (!hConf) {
                const hydroDoc = await db.collection("push_schedules").doc("hydration_behavior_config").get();
                hConf = hydroDoc.exists ? (hydroDoc.data()?.config || {}) : {};
            }
            const stats = await executePersonalizedHydrationDispatch(hConf, todayStr);
            return res.status(200).json({
                success: true,
                message: `Dispatched personalized hydration to ${stats.delivered}/${stats.totalTargeted} devices (skipped ${stats.skippedHealthy} healthy users)`,
                stats: {
                    totalSubscribed: stats.totalTargeted,
                    delivered: stats.delivered,
                    skippedHealthy: stats.skippedHealthy,
                    criticalSent: stats.criticalSent,
                    moderateSent: stats.moderateSent,
                    ios: stats.ios,
                    android: stats.android,
                    other: stats.other
                }
            });
        }

        // Special Route: Smart Slot Dry-Run Preview (read-only, sends nothing)
        if (type === "smart_slot_preview") {
            const { todayStr } = getBangkokDateTime();
            const targetSlot = slot || "dinner";
            let hConf = hydrationConfig;
            if (!hConf && targetSlot === "hydration_behavior") {
                const hydroDoc = await db.collection("push_schedules").doc("hydration_behavior_config").get();
                hConf = hydroDoc.exists ? (hydroDoc.data()?.config || {}) : {};
            }
            const stats = await executeSmartSlotDispatch(targetSlot, {
                hydrationConfig: hConf || {},
                todayStr,
                nowEpochMs: Date.now(),
                dryRun: true
            });
            return res.status(200).json({
                success: true,
                slot: targetSlot,
                stats
            });
        }

        // Special Route: Smart Slot Live Dispatch
        if (type === "smart_slot_dispatch") {
            const { todayStr } = getBangkokDateTime();
            const targetSlot = slot || "dinner";
            let hConf = hydrationConfig;
            if (!hConf && targetSlot === "hydration_behavior") {
                const hydroDoc = await db.collection("push_schedules").doc("hydration_behavior_config").get();
                hConf = hydroDoc.exists ? (hydroDoc.data()?.config || {}) : {};
            }
            const stats = await executeSmartSlotDispatch(targetSlot, {
                hydrationConfig: hConf || {},
                todayStr,
                nowEpochMs: Date.now(),
                dryRun: false
            });
            return res.status(200).json({
                success: true,
                slot: targetSlot,
                message: `Dispatched smart slot [${targetSlot}] to ${stats.delivered}/${stats.totalTargeted} devices (skipped ${stats.skippedCount})`,
                stats
            });
        }

        const pushTitle = title || "🥑 บันทึกสุขภาพประจำวัน";
        const pushBody = body || "คุณมีการแจ้งเตือนใหม่จาก NovaFit Pro";
        const targetAudience = audience || "all";

        const payload = JSON.stringify({
            title: pushTitle,
            body: pushBody,
            icon: "icon-192.png",
            badge: "favicon-32x32.png",
            vibrate: [120, 60, 120],
            tag: "novafit-broadcast-" + (broadcastId || Date.now()),
            data: {
                url: "./",
                timestamp: Date.now()
            }
        });

        const tokensSnap = await db.collection("fcm_tokens").get();
        const sendPromises = [];
        let iosCount = 0;
        let androidCount = 0;
        let otherCount = 0;

        tokensSnap.forEach((docSnap) => {
            const device = docSnap.data();
            if (!device) return;

            // Filter by audience
            if (targetAudience === "google" && !device.isMember) return;
            if (targetAudience === "guest" && device.isMember) return;

            // Filter by specific slot preference if specified
            if (slot && !normalizeSlotPreferenceAllowed(device.notificationPreferences, slot)) {
                return;
            }

            if (device.pushSubscription && device.pushSubscription.endpoint) {
                const platform = (device.platform || "").toLowerCase();
                if (platform.includes("ios") || platform.includes("apple") || platform.includes("iphone") || platform.includes("ipad")) {
                    iosCount++;
                } else if (platform.includes("android")) {
                    androidCount++;
                } else {
                    otherCount++;
                }

                const p = webpush.sendNotification(device.pushSubscription, payload)
                    .then(() => ({ success: true, id: docSnap.id }))
                    .catch(async (err) => {
                        console.warn(`❌ Push to ${docSnap.id} failed:`, err.statusCode || err.message);
                        if (err.statusCode === 410 || err.statusCode === 404) {
                            await db.collection("fcm_tokens").doc(docSnap.id).delete();
                            console.log(`🗑️ Removed expired token: ${docSnap.id}`);
                        }
                        return { success: false, id: docSnap.id, error: err.message };
                    });
                sendPromises.push(p);
            }
        });

        const results = await Promise.allSettled(sendPromises);
        const delivered = results.filter(r => r.status === "fulfilled" && r.value.success).length;

        // Record to Firestore push_broadcasts if not already created
        if (!broadcastId) {
            await db.collection("push_broadcasts").add({
                title: pushTitle,
                body: pushBody,
                audience: targetAudience,
                slot: slot || "broadcast",
                createdAt: admin.firestore.FieldValue.serverTimestamp(),
                sentBy: "CloudFunction",
                deliveredCount: delivered,
                targetDevices: sendPromises.length
            });
        }

        return res.status(200).json({
            success: true,
            message: `Dispatched to ${delivered}/${sendPromises.length} devices`,
            stats: {
                totalSubscribed: sendPromises.length,
                delivered: delivered,
                ios: iosCount,
                android: androidCount,
                other: otherCount
            }
        });
    } catch (err) {
        console.error("sendPushBroadcast error:", err);
        return res.status(500).json({ error: err.message });
    }
});

/**
 * Cloud Functions v2 Cron Scheduler:
 * Runs automatically every 30 minutes between 07:00 and 22:00 (Asia/Bangkok timezone).
 * Checks push_schedules/main_schedule and hydration_behavior_config to dispatch reminders.
 */
exports.scheduledPushReminders = onSchedule({
    schedule: "*/30 7-22 * * *",
    timeZone: "Asia/Bangkok",
    region: "asia-southeast1"
}, async (event) => {
    try {
        const { todayStr, totalMinutes: currentTotalMinutes } = getBangkokDateTime();
        const nowEpochMs = Date.now();

        const [schedDoc, hydroDoc] = await Promise.all([
            db.collection("push_schedules").doc("main_schedule").get(),
            db.collection("push_schedules").doc("hydration_behavior_config").get()
        ]);

        const schedData = schedDoc.exists ? (schedDoc.data() || {}) : {};
        const slots = schedData.slots || {};
        const smartModeEnabled = schedData.smartMode !== false;

        const hData = hydroDoc.exists ? (hydroDoc.data() || {}) : {};
        const hConfig = hData.config || {
            enabled: true,
            triggerTime: "14:30",
            thresholdPct: 50,
            criticalThreshold: 25
        };

        // Determine due slots first to avoid unnecessary Firestore reads when nothing is due
        const dueSlots = [];
        for (const [slotKey, slot] of Object.entries(slots)) {
            if (!slot || slot.enabled === false || !slot.time) continue;
            const [slotH, slotM] = slot.time.split(":").map(Number);
            const slotTotalMinutes = slotH * 60 + slotM;
            const diff = currentTotalMinutes - slotTotalMinutes;
            if (diff >= 0 && diff < 30) {
                const dispatchKey = `${todayStr}_${slot.time}`;
                const lastDispatched = schedData[`lastDispatched_${slotKey}`];
                if (lastDispatched !== todayStr && lastDispatched !== dispatchKey) {
                    dueSlots.push({ slotKey, slot, dispatchKey });
                }
            }
        }

        let isHydroDue = false;
        let hydroDispatchKey = "";
        if (hConfig.enabled !== false) {
            const triggerTime = hConfig.triggerTime || "14:30";
            const [hH, hM] = triggerTime.split(":").map(Number);
            const hTotalMinutes = (isNaN(hH) ? 14 : hH) * 60 + (isNaN(hM) ? 30 : hM);
            const hDiff = currentTotalMinutes - hTotalMinutes;
            if (hDiff >= 0 && hDiff < 30) {
                hydroDispatchKey = `${todayStr}_${triggerTime}`;
                const lastHydroDispatched = hData.lastDispatchedKey || hData.lastDispatched;
                if (lastHydroDispatched !== hydroDispatchKey) {
                    isHydroDue = true;
                }
            }
        }

        if (dueSlots.length === 0 && !isHydroDue) {
            return null;
        }

        // Load users, guest_sessions, and fcm_tokens once for all due triggers in this tick
        const bundle = await loadPushEvaluationBundle();

        // ----------------------------------------------------
        // 💧 Smart Behavioral Hydration Automated Dispatcher (run before hydration_weigh to prevent double-spam)
        // ----------------------------------------------------
        if (isHydroDue) {
            try {
                const triggerTime = hConfig.triggerTime || "14:30";
                const stats = await executePersonalizedHydrationDispatch(hConfig, todayStr, bundle);

                await db.collection("push_schedules").doc("hydration_behavior_config").set({
                    config: hConfig,
                    lastDispatched: `${todayStr} (${triggerTime} น.)`,
                    lastDispatchedKey: hydroDispatchKey,
                    lastDispatchedCount: stats.delivered,
                    skippedHealthyCount: stats.skippedHealthy,
                    conditionBreakdown: stats.conditionBreakdown,
                    lastDispatchedAt: admin.firestore.FieldValue.serverTimestamp()
                }, { merge: true });

                console.log(`💧 Smart Behavioral Hydration dispatched to ${stats.delivered}/${stats.totalTargeted} devices (skipped ${stats.skippedHealthy} healthy).`);
            } catch (hErr) {
                console.warn("Smart Behavioral Hydration dispatch error:", hErr);
            }
        }

        // ----------------------------------------------------
        // 🧠 Per-User Smart Nutrition Slot Reminders (Phase 1)
        // ----------------------------------------------------
        for (const { slotKey, slot, dispatchKey } of dueSlots) {
            if (smartModeEnabled) {
                const stats = await executeSmartSlotDispatch(slotKey, {
                    slotConfig: slot,
                    hydrationConfig: hConfig,
                    todayStr,
                    nowEpochMs,
                    dryRun: false,
                    bundle
                });

                await db.collection("push_schedules").doc("main_schedule").set({
                    [`lastDispatched_${slotKey}`]: dispatchKey,
                    [`lastStats_${slotKey}`]: {
                        delivered: stats.delivered,
                        targeted: stats.totalTargeted,
                        skipped: stats.skippedCount,
                        skipReasons: stats.skipReasons,
                        conditionBreakdown: stats.conditionBreakdown
                    },
                    lastDispatchedAt: admin.firestore.FieldValue.serverTimestamp()
                }, { merge: true });

                console.log(`🧠 Smart reminder [${slotKey}] delivered ${stats.delivered}/${stats.totalTargeted} (skipped ${stats.skippedCount}).`);
            } else {
                // Legacy static pool fallback if smartMode is explicitly disabled in Firestore
                const messages = Array.isArray(slot.messages) && slot.messages.length > 0 ? slot.messages : [];
                const defaults = {
                    breakfast: "อรุณสวัสดิ์! อาหารเช้าแสนอร่อยรออยู่ อย่าลืมบันทึกแคลลง NovaFit กันนะครับ 🥞",
                    lunch: "เที่ยงแล้ว! แวะพักทานข้าวให้อร่อย แล้วบันทึกมื้อเที่ยงกันนะ 🍲",
                    dinner: "มื้อเย็นวันนี้ทานอะไรดี? บันทึกโภชนาการให้ครบเป้าหมายวันนี้กันครับ 🥗",
                    streak_saver: "🔥 โค้งสุดท้ายก่อนหมดวัน! บันทึกอาหารวันนี้เพื่อรักษาสถิติ Streak กันเถอะ",
                    hydration_weigh: "💧 ดื่มน้ำแก้วใหม่กันหน่อย! ร่างกายสดชื่น สมองแล่น เผาผลาญดีขึ้น"
                };
                const chosenMessage = messages.length > 0
                    ? messages[Math.floor(Math.random() * messages.length)]
                    : (defaults[slotKey] || "อย่าลืมดูแลสุขภาพและบันทึกอาหารกับ NovaFit Pro นะครับ 🥑");
                const payload = JSON.stringify({
                    title: `${slot.icon || "🥑"} ${slot.title || "แจ้งเตือนสุขภาพ"}`,
                    body: chosenMessage,
                    icon: "icon-192.png",
                    badge: "favicon-32x32.png",
                    vibrate: [120, 60, 120],
                    tag: `novafit-scheduled-${slotKey}-${todayStr}`,
                    data: { url: "./", timestamp: nowEpochMs }
                });
                const sendPromises = [];
                bundle.devices.forEach(({ id: tokenDocId, data: device }) => {
                    if (!device || !device.pushSubscription || !device.pushSubscription.endpoint) return;
                    if (!normalizeSlotPreferenceAllowed(device.notificationPreferences, slotKey)) return;
                    sendPromises.push(
                        webpush.sendNotification(device.pushSubscription, payload).catch(async (err) => {
                            if (err.statusCode === 410 || err.statusCode === 404) {
                                await db.collection("fcm_tokens").doc(tokenDocId).delete().catch(() => {});
                            }
                        })
                    );
                });
                await Promise.allSettled(sendPromises);
                await db.collection("push_schedules").doc("main_schedule").set({
                    [`lastDispatched_${slotKey}`]: dispatchKey,
                    lastDispatchedAt: admin.firestore.FieldValue.serverTimestamp()
                }, { merge: true });
                console.log(`⏰ Legacy reminder [${slotKey}] dispatched to ${sendPromises.length} devices.`);
            }
        }

        return null;
    } catch (schedErr) {
        console.error("scheduledPushReminders error:", schedErr);
        return null;
    }
});
