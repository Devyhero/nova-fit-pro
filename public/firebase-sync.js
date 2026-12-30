// ==========================================
// NovaFit Pro - Firebase Auth & Cloud Firestore Real-time Sync (v5.2.1)
// ==========================================

import { initializeApp } from "https://www.gstatic.com/firebasejs/11.4.0/firebase-app.js";
import {
    getAuth,
    signInWithPopup,
    GoogleAuthProvider,
    signOut,
    onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/11.4.0/firebase-auth.js";
import {
    initializeFirestore,
    getFirestore,
    doc,
    getDoc,
    setDoc,
    onSnapshot,
    collection,
    query,
    orderBy,
    limit,
    updateDoc,
    addDoc,
    deleteDoc
} from "https://www.gstatic.com/firebasejs/11.4.0/firebase-firestore.js";

const firebaseConfig = {
    apiKey: "AIzaSyAdsQGWeZmSgyje6OT8ekH1o3vAoXuwhNY",
    authDomain: "fitmacro-pro-benz.firebaseapp.com",
    projectId: "fitmacro-pro-benz",
    storageBucket: "fitmacro-pro-benz.firebasestorage.app",
    messagingSenderId: "1042669675366",
    appId: "1:1042669675366:web:ca7b10af6e148575301ea7",
    measurementId: "G-37SPY4P1NY"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
let db;
try {
    db = initializeFirestore(app, { ignoreUndefinedProperties: true });
} catch (e) {
    db = getFirestore(app);
}
const googleProvider = new GoogleAuthProvider();

function sanitizeForFirestore(value) {
    if (value === null) return null;
    if (value === undefined) return undefined;
    const t = typeof value;
    if (t === 'number') return Number.isFinite(value) ? value : 0;
    if (t === 'string' || t === 'boolean') return value;
    if (t === 'function' || t === 'symbol') return undefined;
    if (Array.isArray(value)) {
        const arr = [];
        for (let i = 0; i < value.length; i++) {
            const cleaned = sanitizeForFirestore(value[i]);
            if (cleaned !== undefined) arr.push(cleaned);
        }
        return arr;
    }
    if (t === 'object') {
        const out = {};
        for (const [k, v] of Object.entries(value)) {
            if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue;
            const cleaned = sanitizeForFirestore(v);
            if (cleaned !== undefined) out[k] = cleaned;
        }
        return out;
    }
    return value;
}
window.sanitizeForFirestore = sanitizeForFirestore;

// Persistent device ID to distinguish between visits on THIS device vs actual remote updates
let myDeviceId = localStorage.getItem('fitmacro_device_id');
if (!myDeviceId) {
    myDeviceId = 'dev_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 9);
    try {
        localStorage.setItem('fitmacro_device_id', myDeviceId);
    } catch (e) { }
}

// Unique ID for this specific browser tab/session
const mySessionId = 'sess_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);

// Device Category & Platform Detection for Admin Analytics
const ua = navigator.userAgent || '';
const isMobileDevice = /iPhone|iPad|iPod|Android|Mobile/i.test(ua);
const platformName = /iPhone|iPad|iPod/i.test(ua) ? 'iOS' : /Android/i.test(ua) ? 'Android' : /Macintosh|Mac OS/i.test(ua) ? 'macOS' : /Windows/i.test(ua) ? 'Windows' : 'Other';
const deviceCategory = isMobileDevice ? 'Mobile' : 'Desktop';

let currentUser = null;
let cloudSyncTimer = null;
let unsubscribeSnapshot = null;
let isFirstSnapshot = true;
let hasPendingCloudSync = false;
let isCloudSyncLocked = true; // Lock writes until initial cloud download/merge completes
let lastAppliedStateSignature = null;
let syncRetryTimer = null;
let syncRetryCount = 0;
const MAX_SYNC_RETRIES = 3;

function getCloudStateSignature(docData) {
    if (!docData || typeof docData !== 'object') return '';
    if (docData.stateUpdatedAt) return String(docData.stateUpdatedAt);
    try {
        return JSON.stringify(docData.state || {});
    } catch (e) {
        return String(docData.updatedAt || '');
    }
}

// Offline status handling
window.addEventListener('offline', () => {
    hasPendingCloudSync = true;
    const badge = document.getElementById('cloudStatusBadge');
    if (badge) {
        badge.classList.remove('hidden');
        badge.classList.add('flex');
        badge.textContent = '📶 ออฟไลน์ (บันทึกในเครื่องแล้ว)';
    }
    const indicator = document.getElementById('cloudSyncIndicator');
    if (indicator) {
        indicator.className = 'w-2 h-2 rounded-full bg-amber-500 animate-pulse';
        indicator.title = 'ออฟไลน์: ข้อมูลถูกบันทึกในเครื่องปลอดภัย เมื่อมีเน็ตจะส่งขึ้น Cloud อัตโนมัติ';
    }
    if (window.showToast) {
        window.showToast('📶 ทำงานแบบออฟไลน์: ข้อมูลบันทึกในเครื่องแล้ว เมื่อต่อเน็ตจะซิงค์ให้อัตโนมัติ');
    }
});

// Online status handling
window.addEventListener('online', () => {
    const badge = document.getElementById('cloudStatusBadge');
    if (badge) {
        badge.classList.remove('hidden');
        badge.classList.add('flex');
        badge.textContent = '☁️ กำลังซิงค์ข้อมูลกับ Cloud...';
    }
    const indicator = document.getElementById('cloudSyncIndicator');
    if (indicator) {
        indicator.className = 'w-2 h-2 rounded-full bg-emerald-500 animate-pulse';
        indicator.title = 'Cloud Firestore ออนไลน์';
    }
    if (currentUser) {
        if (window.showToast) {
            window.showToast('📶 กลับมาออนไลน์แล้ว: กำลังส่งข้อมูลขึ้น Cloud...');
        }
        window.triggerCloudSync(true);
    }
});

// Fetch System AI Configuration (Gemini API Key) from Firestore
async function fetchSystemAiConfig() {
    try {
        const snap = await getDoc(doc(db, 'system_config', 'ai'));
        if (snap.exists()) {
            const aiConfig = snap.data();
            if (aiConfig) {
                if (aiConfig.geminiApiKey) {
                    window._systemGeminiApiKey = aiConfig.geminiApiKey;
                    try {
                        localStorage.setItem('novafit_system_gemini_api_key', aiConfig.geminiApiKey);
                    } catch (e) { }
                }
                if (aiConfig.dailyQuota) {
                    window._systemDailyQuota = Number(aiConfig.dailyQuota);
                    try {
                        localStorage.setItem('novafit_system_daily_quota', aiConfig.dailyQuota);
                    } catch (e) { }
                }
                if (window.updateAiSnapQuotaDisplay) {
                    window.updateAiSnapQuotaDisplay();
                }
            }
        }
    } catch (err) {
        // Non-fatal: if offline or rules block, fallback to cached or manual key
        console.warn('System AI config fetch skipped or failed:', err);
    }
}

// Fetch & Listen System Mascot & AI Companion Configuration from Firestore (system_config/mascot) - v5.9.23
let unsubscribeMascotConfig = null;

function setupRealtimeMascotConfigListener() {
    if (unsubscribeMascotConfig) {
        unsubscribeMascotConfig();
        unsubscribeMascotConfig = null;
    }

    try {
        const mascotDocRef = doc(db, 'system_config', 'mascot');
        unsubscribeMascotConfig = onSnapshot(mascotDocRef, (snap) => {
            if (snap.exists()) {
                const mascotConfig = snap.data();
                if (mascotConfig && typeof window.applyRemoteMascotConfig === 'function') {
                    window.applyRemoteMascotConfig(mascotConfig);
                }
            }
        }, (err) => {
            console.warn('Realtime mascot config listener fallback or failed:', err);
        });
    } catch (err) {
        console.warn('Failed to attach realtime mascot config listener:', err);
    }
}
window.setupRealtimeMascotConfigListener = setupRealtimeMascotConfigListener;

async function fetchSystemMascotConfig() {
    try {
        const snap = await getDoc(doc(db, 'system_config', 'mascot'));
        if (snap.exists()) {
            const mascotConfig = snap.data();
            if (mascotConfig && typeof window.applyRemoteMascotConfig === 'function') {
                window.applyRemoteMascotConfig(mascotConfig);
            }
        }
    } catch (err) {
        console.warn('System mascot config fetch skipped or failed:', err);
    }
}
window.fetchSystemMascotConfig = fetchSystemMascotConfig;

// Real-Time System Maintenance Mode Engine (system_config/maintenance) - v5.9.28
let unsubscribeMaintenanceConfig = null;
let currentMaintenanceConfig = { enabled: false, message: '', estimatedTime: '', allowAdmin: true };

function applyMaintenanceConfig(config) {
    if (!config) return;
    currentMaintenanceConfig = Object.assign(currentMaintenanceConfig, config);
    const modal = document.getElementById('novaMaintenanceModal');
    const msgEl = document.getElementById('maintenanceNoticeMessage');
    const estBox = document.getElementById('maintenanceEstimatedBox');
    const estTime = document.getElementById('maintenanceEstimatedTime');

    if (!modal) return;

    // Check if current authenticated user is an administrator
    const user = auth.currentUser;
    const isAdmin = user && user.email && ['benznova01@gmail.com', 'parinya6969@gmail.com'].includes(user.email.toLowerCase());

    if (currentMaintenanceConfig.enabled && !(isAdmin && currentMaintenanceConfig.allowAdmin)) {
        if (msgEl && currentMaintenanceConfig.message) {
            msgEl.textContent = currentMaintenanceConfig.message;
        }
        if (estBox && estTime) {
            if (currentMaintenanceConfig.estimatedTime) {
                estTime.textContent = currentMaintenanceConfig.estimatedTime;
                estBox.classList.remove('hidden');
            } else {
                estBox.classList.add('hidden');
            }
        }
        modal.classList.remove('hidden');
        if (window.dismissAppPreloader) window.dismissAppPreloader();
    } else {
        modal.classList.add('hidden');
    }
}
window.applyMaintenanceConfig = applyMaintenanceConfig;
window.getCurrentMaintenanceConfig = () => currentMaintenanceConfig;

function setupRealtimeMaintenanceListener() {
    if (unsubscribeMaintenanceConfig) {
        unsubscribeMaintenanceConfig();
        unsubscribeMaintenanceConfig = null;
    }
    try {
        const maintDocRef = doc(db, 'system_config', 'maintenance');
        unsubscribeMaintenanceConfig = onSnapshot(maintDocRef, (snap) => {
            if (snap.exists()) {
                applyMaintenanceConfig(snap.data());
            } else {
                applyMaintenanceConfig({ enabled: false });
            }
        }, (err) => {
            console.warn('Maintenance listener fallback or skipped:', err);
        });
    } catch (e) {
        console.warn('Failed to attach maintenance listener:', e);
    }
}
window.setupRealtimeMaintenanceListener = setupRealtimeMaintenanceListener;

// Real-Time Central Food Database Sync Engine (system_config/central_foods) - v5.9.30
let unsubscribeCentralFoodsConfig = null;
function setupRealtimeCentralFoodsListener() {
    if (unsubscribeCentralFoodsConfig) {
        unsubscribeCentralFoodsConfig();
        unsubscribeCentralFoodsConfig = null;
    }
    try {
        const centralRef = doc(db, 'system_config', 'central_foods');
        unsubscribeCentralFoodsConfig = onSnapshot(centralRef, (snap) => {
            if (snap.exists()) {
                const data = snap.data();
                if (data && Array.isArray(data.items) && typeof window.applyCentralFoodsFromCloud === 'function') {
                    window.applyCentralFoodsFromCloud(data.items);
                }
            }
        }, (err) => {
            console.warn('Central foods listener fallback or skipped:', err);
        });
    } catch (e) {
        console.warn('Failed to attach central foods listener:', e);
    }
}
window.setupRealtimeCentralFoodsListener = setupRealtimeCentralFoodsListener;

// Initialize realtime listeners immediately
setupRealtimeMascotConfigListener();
setupRealtimeMaintenanceListener();
setupRealtimeCentralFoodsListener();

// Listen for authentication changes
onAuthStateChanged(auth, async (user) => {
    currentUser = user;
    window.currentUser = user;
    updateAuthUI(user);
    if (typeof window.updateNovaChatQuotaUI === 'function') {
        window.updateNovaChatQuotaUI();
    }

    // Clean up previous real-time listener if any
    if (unsubscribeSnapshot) {
        unsubscribeSnapshot();
        unsubscribeSnapshot = null;
    }
    if (unsubscribeNotifications) {
        unsubscribeNotifications();
        unsubscribeNotifications = null;
    }

    if (user) {
        setupRealtimeCloudListener(user);
        setupRealtimeNotificationsListener(user);
        fetchSystemAiConfig();
        // Clean up or delete orphaned guest session to prevent duplicate user in Admin
        cleanUpConvertedGuestSession(user);
    } else {
        userNotifications = [];
        updateNotificationBadge(0);
        // Phase 1: Trigger Guest Session heartbeat sync (only if user has active diary logs)
        syncGuestSession();
    }

    // Always setup & fetch mascot remote config (for both guest & logged in users)
    setupRealtimeMascotConfigListener();

    if (window.syncPushTokenToCloud) {
        window.syncPushTokenToCloud();
    }

    if (window.updateAiSnapQuotaDisplay) {
        window.updateAiSnapQuotaDisplay();
    }
});

function updateAuthUI(user) {
    const btnLogin = document.getElementById('btnGoogleLogin');
    const userPill = document.getElementById('userProfilePill');
    const userAvatar = document.getElementById('userAvatar');
    const userName = document.getElementById('userName');
    const dropdownName = document.getElementById('dropdownUserFullName');
    const dropdownEmail = document.getElementById('dropdownUserEmail');
    const cloudBadge = document.getElementById('cloudStatusBadge');

    if (user) {
        if (btnLogin) btnLogin.classList.add('hidden');
        if (userPill) userPill.classList.remove('hidden');
        const effectiveAvatar = (window.state && window.state.userAvatarUrl) || user.photoURL || 'https://www.gravatar.com/avatar/?d=mp';
        const effectiveName = (window.state && window.state.userDisplayName) || (user.displayName ? user.displayName.split(' ')[0] : 'ผู้ใช้');
        const effectiveFullName = (window.state && window.state.userDisplayName) || user.displayName || 'ผู้ใช้งาน NovaFit Pro';
        if (userAvatar) userAvatar.src = effectiveAvatar;
        if (userName) userName.textContent = effectiveName;
        if (dropdownName) dropdownName.textContent = effectiveFullName;
        if (dropdownEmail) dropdownEmail.textContent = user.email || '';
        if (cloudBadge) {
            cloudBadge.classList.remove('hidden');
            cloudBadge.classList.add('flex');
            cloudBadge.textContent = '☁️ Cloud ซิงค์แล้ว';
        }
    } else {
        if (btnLogin) btnLogin.classList.remove('hidden');
        if (userPill) userPill.classList.add('hidden');
        if (cloudBadge) {
            cloudBadge.classList.add('hidden');
            cloudBadge.classList.remove('flex');
        }
    }

    const adminLink = document.getElementById('btnAdminDashboard');
    const adminSection = document.getElementById('adminToolsSection');
    const btnGuestWardrobe = document.getElementById('btnGuestWardrobe');
    if (btnGuestWardrobe) {
        btnGuestWardrobe.classList.toggle('hidden', !!user);
    }
    if (window.renderPrestigeFrames) {
        window.renderPrestigeFrames();
    }
    const isAdmin = user && user.email && ['benznova01@gmail.com', 'parinya6969@gmail.com'].includes(user.email.toLowerCase());
    if (adminLink) {
        adminLink.classList.toggle('hidden', !isAdmin);
    }
    if (adminSection) {
        adminSection.classList.toggle('hidden', !isAdmin);
    }

    // Re-evaluate maintenance modal with updated admin auth state
    if (typeof applyMaintenanceConfig === 'function' && typeof currentMaintenanceConfig !== 'undefined') {
        applyMaintenanceConfig(currentMaintenanceConfig);
    }
}

// Live Real-Time Multi-Device Listener (Phone <-> Computer instant sync)
function setupRealtimeCloudListener(user) {
    isFirstSnapshot = true;
    isCloudSyncLocked = true;
    lastAppliedStateSignature = null;
    const userDocRef = doc(db, 'users', user.uid);

    unsubscribeSnapshot = onSnapshot(userDocRef, (snap) => {
        if (!snap.exists()) {
            // First time login for this Google account! (No existing cloud doc)
            isFirstSnapshot = false;
            isCloudSyncLocked = false;
            const nowIso = new Date().toISOString();
            setDoc(userDocRef, {
                email: user.email,
                displayName: user.displayName,
                photoURL: user.photoURL,
                createdAt: nowIso,
                updatedAt: nowIso,
                lastUpdatedBy: mySessionId,
                lastUpdatedByDevice: myDeviceId,
                stateUpdatedAt: nowIso,
                stateUpdatedBy: mySessionId,
                stateUpdatedByDevice: myDeviceId,
                deviceCategory: deviceCategory,
                platform: platformName,
                profileConfigured: !!window.state?.profileConfigured,
                state: sanitizeForFirestore(window.state)
            }).then(() => {
                lastAppliedStateSignature = nowIso;
                hasPendingCloudSync = false;
            }).catch(err => {
                hasPendingCloudSync = true;
                console.warn('Init firestore doc failed:', err);
            });

            const promptKey = 'novafit_profile_prompted_' + user.uid;
            if (!localStorage.getItem(promptKey)) {
                localStorage.setItem(promptKey, 'true');
                setTimeout(() => {
                    if (window.openProfileSettingsModal) {
                        window.openProfileSettingsModal();
                    }
                    if (window.showToast) {
                        window.showToast(`🎉 ยินดีต้อนรับคุณ ${user.displayName || ''}! กรุณากรอกข้อมูลร่างกายเพื่อเริ่มต้นใช้งาน`);
                    }
                }, 400);
            }
            return;
        }

        const cloudData = snap.data();
        if (!cloudData) {
            isCloudSyncLocked = false;
            if (hasPendingCloudSync) window.triggerCloudSync(false, true);
            return;
        }

        // Always save local safety backup of whatever cloud has
        if (cloudData.state) {
            try {
                localStorage.setItem('novafit_cloud_backup_latest', JSON.stringify(cloudData.state));
                localStorage.setItem('novafit_cloud_backup_time', new Date().toISOString());
            } catch (e) { }
        }

        // If this update was saved by THIS exact active session, ignore to prevent redraw loops
        if (cloudData.lastUpdatedBy === mySessionId || cloudData.stateUpdatedBy === mySessionId) {
            if (isFirstSnapshot) {
                isFirstSnapshot = false;
                lastAppliedStateSignature = getCloudStateSignature(cloudData);
                isCloudSyncLocked = false;
            }
            return;
        }

        // On first snapshot upon entering the app / logging in:
        if (isFirstSnapshot) {
            isFirstSnapshot = false;
            lastAppliedStateSignature = getCloudStateSignature(cloudData);

            const promptKey = 'novafit_profile_prompted_' + user.uid;
            const tourKey = 'novafit_tour_seen_' + user.uid;
            const alreadyPrompted = localStorage.getItem(promptKey);
            const tourAlreadySeen = localStorage.getItem(tourKey) || localStorage.getItem('novafit_tour_seen') || cloudData?.tourSeen;
            const hasExistingWeight = window.state?.profile?.weight && Number(window.state.profile.weight) > 0 && !window._isFirstTimeVisitor;

            if (cloudData && !tourAlreadySeen && !alreadyPrompted && !hasExistingWeight) {
                // Show App Tour first for new cloud member
                localStorage.setItem(tourKey, 'true');
                setTimeout(() => {
                    if (window.openAppTourModal) {
                        window.openAppTourModal();
                    }
                }, 400);
            } else if (cloudData && !cloudData.profileConfigured && !alreadyPrompted && !hasExistingWeight) {
                localStorage.setItem(promptKey, 'true');
                setTimeout(() => {
                    if (window.openProfileSettingsModal) {
                        window.openProfileSettingsModal();
                    }
                    if (window.showToast) {
                        window.showToast(`👋 ยินดีต้อนรับคุณ ${user.displayName || ''}! กรุณากรอกข้อมูลร่างกายเพื่อเริ่มต้นใช้งาน`);
                    }
                }, 400);
            }

            // CRITICAL FIX: ALWAYS apply and merge cloud data into local state!
            // Never skip based on myDeviceId, because a computer that opens without login has empty state.
            let mergeResult = null;
            if (cloudData.state && window.applyCloudState) {
                if (cloudData.pet && (!cloudData.state.pet || !cloudData.state.pet.selectedPetId)) {
                    cloudData.state.pet = { ...(cloudData.state.pet || {}), ...cloudData.pet };
                }
                mergeResult = window.applyCloudState(cloudData.state, true);
            }

            // Unlock uploads only AFTER cloud state has been applied and merged into local state
            isCloudSyncLocked = false;

            // CRITICAL: Flush any recovered/unsynced local data to Cloud immediately
            if ((mergeResult && mergeResult.localHadExtraData) || hasPendingCloudSync) {
                hasPendingCloudSync = true;
                window.triggerCloudSync(false, true);
            }

            const badge = document.getElementById('cloudStatusBadge');
            if (badge) {
                badge.classList.remove('hidden');
                badge.classList.add('flex');
                badge.textContent = '☁️ Cloud ซิงค์แล้ว';
            }
            return;
        }

        // Ignore metadata-only updates (e.g. tourSeen, profileConfigured, customDisplayName) where state did not change
        const incomingSig = getCloudStateSignature(cloudData);
        if (incomingSig && incomingSig === lastAppliedStateSignature) {
            return;
        }
        lastAppliedStateSignature = incomingSig;

        // Live real-time update arriving from another active device while running
        if (cloudData.state && window.applyCloudState) {
            if (cloudData.pet && (!cloudData.state.pet || !cloudData.state.pet.selectedPetId)) {
                cloudData.state.pet = { ...(cloudData.state.pet || {}), ...cloudData.pet };
            }
            if (hasPendingCloudSync || cloudSyncTimer) {
                // Local has unsynced edits: NEVER overwrite destructively! Merge and push.
                window.applyCloudState(cloudData.state, true);
                window.triggerCloudSync(false, true);
                return;
            }
            window.applyCloudState(cloudData.state, false);
            const badge = document.getElementById('cloudStatusBadge');
            if (badge) {
                badge.classList.remove('hidden');
                badge.classList.add('flex');
                badge.textContent = '⚡ อัปเดตสดจากอุปกรณ์อื่น (' + new Date().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) + ')';
            }
            if (cloudData.lastUpdatedByDevice !== myDeviceId && window.showToast) {
                window.showToast('⚡ ซิงค์ข้อมูลล่าสุดจากอุปกรณ์อื่นเรียบร้อย!');
            }
        }
    }, (err) => {
        console.warn('Real-time snapshot listener error:', err);
        const badge = document.getElementById('cloudStatusBadge');
        if (badge) badge.textContent = !navigator.onLine ? '📶 ออฟไลน์ (บันทึกในเครื่องแล้ว)' : '⚠️ ซิงค์ขัดข้อง';
    });
}

// ==========================================
// GUEST SESSION HEARTBEAT & ACTIVITY TRACKING (v5.9.4 Phase 1)
// ==========================================
async function cleanUpConvertedGuestSession(user) {
    if (!user || !myDeviceId) return;
    try {
        const guestDocRef = doc(db, 'guest_sessions', myDeviceId);
        await deleteDoc(guestDocRef);
        console.log('🧹 Converted guest session removed for device:', myDeviceId);
    } catch (err) {
        // Fallback: If delete disallowed or fails, mark as converted
        try {
            const guestDocRef = doc(db, 'guest_sessions', myDeviceId);
            await setDoc(guestDocRef, {
                deviceId: myDeviceId,
                isConverted: true,
                convertedToUid: user.uid,
                convertedEmail: user.email || '',
                convertedAt: new Date().toISOString()
            }, { merge: true });
        } catch (e) {
            console.warn('Guest conversion tag skipped:', e);
        }
    }
}
window.cleanUpConvertedGuestSession = cleanUpConvertedGuestSession;

let guestSyncTimer = null;
let lastGuestSyncTime = 0;

async function syncGuestSession(force = false) {
    if (currentUser) return; // Only track unauthenticated visitors
    if (!navigator.onLine) return;

    const now = Date.now();
    // Throttle automatic heartbeats to at most once every 30 seconds unless force=true
    if (!force && (now - lastGuestSyncTime < 30000)) return;

    clearTimeout(guestSyncTimer);
    guestSyncTimer = setTimeout(async () => {
        if (currentUser || !navigator.onLine) return;
        try {
            const guestDocRef = doc(db, 'guest_sessions', myDeviceId);
            const todayStr = (window.getTodayStr && window.getTodayStr()) || new Date().toISOString().split('T')[0];
            const currentState = window.state || {};
            const mealsToday = (currentState.logsByDate && currentState.logsByDate[todayStr]) || [];
            const waterToday = (currentState.waterByDate && currentState.waterByDate[todayStr]) || 0;
            const workoutsToday = (currentState.workoutsByDate && currentState.workoutsByDate[todayStr]) || [];
            const calToday = mealsToday.reduce((sum, m) => sum + (Number(m.cal) || 0), 0);

            // Real Active User Guard: Only record guest session if user actually has real diary data
            const hasMeals = mealsToday.length > 0 || (currentState.logsByDate && Object.values(currentState.logsByDate).some(arr => Array.isArray(arr) && arr.length > 0));
            const hasWater = waterToday > 0 || (currentState.waterByDate && Object.values(currentState.waterByDate).some(n => Number(n) > 0));
            const hasWorkouts = workoutsToday.length > 0 || (currentState.workoutsByDate && Object.values(currentState.workoutsByDate).some(arr => Array.isArray(arr) && arr.length > 0));
            const hasWeight = currentState.weightsByDate && Object.values(currentState.weightsByDate).some(w => Number(w) > 0);
            const hasCustomProfile = !!(currentState.userDisplayName && currentState.userDisplayName.trim() !== '' && currentState.userDisplayName !== 'Guest');
            const hasRealActivity = hasMeals || hasWater || hasWorkouts || hasWeight || hasCustomProfile;

            // Zero-Activity Guard: Do not write ghost bounce sessions to Firestore unless force=true
            if (!hasRealActivity && !force) {
                return;
            }

            let firstSeen = localStorage.getItem('novafit_first_seen');
            if (!firstSeen) {
                firstSeen = new Date().toISOString();
                try { localStorage.setItem('novafit_first_seen', firstSeen); } catch (e) { }
            }

            const guestPayload = {
                deviceId: myDeviceId,
                isGuest: true,
                provider: 'guest',
                displayName: (currentState.userDisplayName ? `${currentState.userDisplayName} (${platformName})` : `ผู้ใช้ทั่วไป (${platformName})`),
                avatarUrl: currentState.userAvatarUrl || '',
                platform: platformName,
                deviceCategory: deviceCategory,
                pwa: !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches),
                firstSeen: firstSeen,
                updatedAt: new Date().toISOString(),
                lastActive: new Date().toISOString(),
                clientVersion: (typeof APP_VERSION !== 'undefined' ? APP_VERSION : '5.9.6'),
                state: sanitizeForFirestore(currentState),
                stats: {
                    mealsCountToday: mealsToday.length,
                    calToday: calToday,
                    waterGlassesToday: waterToday,
                    workoutsCountToday: workoutsToday.length,
                    streakDays: Number(currentState.streakDays) || 0,
                    prestigeFrame: currentState.prestigeFrame || 'novice'
                }
            };

            await setDoc(guestDocRef, guestPayload, { merge: true });
            lastGuestSyncTime = Date.now();
            console.log('📡 Guest session heartbeat recorded for device:', myDeviceId);
        } catch (err) {
            console.warn('Guest session sync failed quietly:', err);
        }
    }, force ? 100 : 2000);
}
window.syncGuestSession = syncGuestSession;

window.syncProfileDataToCloud = async function () {
    try {
        const customName = (window.state && window.state.userDisplayName) || '';
        const customAvatar = (window.state && window.state.userAvatarUrl) || '';
        if (currentUser && currentUser.uid) {
            const userDocRef = doc(db, 'users', currentUser.uid);
            await setDoc(userDocRef, {
                customDisplayName: customName,
                customAvatarUrl: customAvatar,
                displayName: customName || currentUser.displayName,
                photoURL: customAvatar || currentUser.photoURL,
                updatedAt: new Date().toISOString(),
                lastUpdatedBy: mySessionId,
                lastUpdatedByDevice: myDeviceId
            }, { merge: true });
        } else {
            syncGuestSession(true);
        }
    } catch (e) {
        console.warn('syncProfileDataToCloud error:', e);
    }
};

// ==========================================
// 🛡️ SECURITY AUDIT & ANTI-CHEAT LOGGING (Phase 3)
// ==========================================
window.recordSecurityAuditLog = async function (logData) {
    if (!logData) return;
    try {
        const payload = {
            type: logData.type || 'SUSPICIOUS_ACTIVITY',
            reason: logData.reason || 'Unauthorized modification attempt',
            timestamp: new Date().toISOString(),
            deviceId: myDeviceId,
            userId: currentUser ? currentUser.uid : 'guest',
            userEmail: currentUser ? (currentUser.email || 'authenticated') : 'guest',
            platform: platformName,
            deviceCategory: deviceCategory,
            details: logData.details || {},
            userAgent: navigator.userAgent || 'unknown'
        };
        const logsCol = collection(db, 'security_audit_logs');
        await addDoc(logsCol, payload);
        console.warn('🛡️ Security audit incident recorded:', payload.type, payload.reason);
    } catch (err) {
        console.warn('Could not record security audit log to Firestore:', err);
    }
};

window.triggerCloudSync = function (showSuccessToast = false, forceImmediate = false) {
    if (!currentUser) {
        syncGuestSession();
        return;
    }
    hasPendingCloudSync = true;
    if (isCloudSyncLocked) {
        console.warn('triggerCloudSync paused: Waiting for initial cloud snapshot to merge.');
        return;
    }
    clearTimeout(cloudSyncTimer);
    if (syncRetryTimer) {
        clearTimeout(syncRetryTimer);
        syncRetryTimer = null;
    }

    const performSync = async () => {
        if (!currentUser || isCloudSyncLocked) return;
        const badge = document.getElementById('cloudStatusBadge');
        if (!navigator.onLine) {
            hasPendingCloudSync = true;
            if (badge) {
                badge.classList.remove('hidden');
                badge.classList.add('flex');
                badge.textContent = '📶 ออฟไลน์ (บันทึกในเครื่องแล้ว)';
            }
            return;
        }

        try {
            if (badge) {
                badge.classList.remove('hidden');
                badge.classList.add('flex');
                badge.textContent = '☁️ กำลังซิงค์...';
            }
            const userDocRef = doc(db, 'users', currentUser.uid);
            const nowIso = new Date().toISOString();
            await setDoc(userDocRef, {
                email: currentUser.email,
                displayName: currentUser.displayName,
                photoURL: currentUser.photoURL,
                updatedAt: nowIso,
                lastUpdatedBy: mySessionId,
                lastUpdatedByDevice: myDeviceId,
                stateUpdatedAt: nowIso,
                stateUpdatedBy: mySessionId,
                stateUpdatedByDevice: myDeviceId,
                deviceCategory: deviceCategory,
                platform: platformName,
                profileConfigured: !!window.state?.profileConfigured,
                state: sanitizeForFirestore(window.state)
            }, { merge: true });
            hasPendingCloudSync = false;
            syncRetryCount = 0;
            lastAppliedStateSignature = nowIso;
            if (badge) {
                badge.textContent = '☁️ ซิงค์แล้ว (' + new Date().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) + ')';
            }
            if (showSuccessToast && window.showToast) {
                window.showToast('☁️ ซิงค์ข้อมูลล่าสุดขึ้น Cloud เรียบร้อย!');
            }
        } catch (err) {
            console.error('Auto cloud sync failed:', err);
            hasPendingCloudSync = true;
            if (badge) {
                badge.textContent = !navigator.onLine ? '📶 ออฟไลน์ (บันทึกในเครื่องแล้ว)' : '⚠️ รอซิงค์ใหม่';
            }
            if (navigator.onLine && syncRetryCount < MAX_SYNC_RETRIES) {
                syncRetryCount++;
                syncRetryTimer = setTimeout(() => {
                    syncRetryTimer = null;
                    window.triggerCloudSync(false, true);
                }, 4000 * syncRetryCount);
            }
        }
    };

    if (forceImmediate) {
        performSync();
    } else {
        cloudSyncTimer = setTimeout(performSync, 250);
    }
};

window.handleGoogleLogin = async function () {
    if (window.showMiniLoader) window.showMiniLoader('กำลังเชื่อมต่อ Google...');
    try {
        await signInWithPopup(auth, googleProvider);
    } catch (err) {
        console.error('Google Sign-in error:', err);
        if (err.code === 'auth/operation-not-allowed' || err.code === 'auth/configuration-not-found') {
            alert('⚠️ ยังไม่ได้เปิดใช้งาน Google Sign-In ใน Firebase Console ครับ!\n\nวิธีเปิดง่ายๆ:\n1. เข้า Firebase Console > Authentication > แท็บ "Sign-in method"\n2. คลิกเลือก "Google"\n3. กดเปิดสวิตช์ Enable แล้วกด Save');
        } else if (err.code !== 'auth/popup-closed-by-user') {
            alert('การเข้าสู่ระบบไม่สำเร็จ: ' + (err.message || err.code));
        }
    } finally {
        if (window.hideMiniLoader) window.hideMiniLoader();
    }
};
window.loginWithGoogle = window.handleGoogleLogin;

window.handleUserLogout = async function () {
    if (!confirm('ต้องการออกจากระบบใช่หรือไม่? (ข้อมูลในเครื่องยังคงอยู่)')) return;
    if (window.showMiniLoader) window.showMiniLoader('กำลังออกจากระบบ...');
    try {
        if (unsubscribeSnapshot) {
            unsubscribeSnapshot();
            unsubscribeSnapshot = null;
        }
        await signOut(auth);
        const dropdown = document.getElementById('userDropdown');
        if (dropdown) dropdown.classList.add('hidden');
        if (window.showToast) window.showToast('🚪 ออกจากระบบเรียบร้อย');
    } catch (err) {
        console.error('Logout error:', err);
    } finally {
        if (window.hideMiniLoader) window.hideMiniLoader();
    }
};

window.manualCloudSync = async function (silent = false) {
    if (!currentUser) {
        if (!silent) alert('กรุณาเข้าสู่ระบบก่อนซิงค์ข้อมูลครับ');
        return;
    }
    if (!navigator.onLine) {
        if (!silent) alert('ขณะนี้ออฟไลน์อยู่ ข้อมูลถูกบันทึกในเครื่องเรียบร้อยแล้ว เมื่อต่อเน็ตจะซิงค์ให้อัตโนมัติครับ');
        return;
    }
    if (!silent && window.showMiniLoader) window.showMiniLoader('กำลังซิงค์ข้อมูล Cloud...');
    try {
        const dropdown = document.getElementById('userDropdown');
        if (dropdown) dropdown.classList.add('hidden');
        if (!silent && window.showToast) window.showToast('🔄 กำลังซิงค์ข้อมูลกับ Cloud Firestore...');
        const userDocRef = doc(db, 'users', currentUser.uid);
        const nowIso = new Date().toISOString();
        await setDoc(userDocRef, {
            email: currentUser.email,
            displayName: currentUser.displayName,
            photoURL: currentUser.photoURL,
            updatedAt: nowIso,
            lastUpdatedBy: mySessionId,
            lastUpdatedByDevice: myDeviceId,
            stateUpdatedAt: nowIso,
            stateUpdatedBy: mySessionId,
            stateUpdatedByDevice: myDeviceId,
            deviceCategory: deviceCategory,
            platform: platformName,
            state: sanitizeForFirestore(window.state)
        }, { merge: true });
        hasPendingCloudSync = false;
        syncRetryCount = 0;
        lastAppliedStateSignature = nowIso;
        const badge = document.getElementById('cloudStatusBadge');
        if (badge) {
            badge.classList.remove('hidden');
            badge.classList.add('flex');
            badge.textContent = '☁️ ซิงค์แล้ว (' + new Date().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) + ')';
        }
        if (!silent && window.showToast) window.showToast('✓ ซิงค์ข้อมูลกับ Cloud สำเร็จแล้ว!');
    } catch (err) {
        if (!silent) alert('ไม่สามารถซิงค์ได้: ' + (err.message || err));
    } finally {
        if (!silent && window.hideMiniLoader) window.hideMiniLoader();
    }
};

window.toggleUserDropdown = function () {
    const dropdown = document.getElementById('userDropdown');
    const toolsDropdown = document.getElementById('toolsDropdownMenu');
    if (toolsDropdown) toolsDropdown.classList.add('hidden');
    if (dropdown) dropdown.classList.toggle('hidden');
};

// Immediately flush pending sync if user switches apps on mobile
function flushPendingSync() {
    if (currentUser && !isCloudSyncLocked && (cloudSyncTimer || hasPendingCloudSync) && navigator.onLine) {
        clearTimeout(cloudSyncTimer);
        cloudSyncTimer = null;
        if (syncRetryTimer) {
            clearTimeout(syncRetryTimer);
            syncRetryTimer = null;
        }
        const userDocRef = doc(db, 'users', currentUser.uid);
        const nowIso = new Date().toISOString();
        lastAppliedStateSignature = nowIso;
        setDoc(userDocRef, {
            email: currentUser.email,
            displayName: currentUser.displayName,
            photoURL: currentUser.photoURL,
            updatedAt: nowIso,
            lastUpdatedBy: mySessionId,
            lastUpdatedByDevice: myDeviceId,
            stateUpdatedAt: nowIso,
            stateUpdatedBy: mySessionId,
            stateUpdatedByDevice: myDeviceId,
            deviceCategory: deviceCategory,
            platform: platformName,
            profileConfigured: !!window.state?.profileConfigured,
            state: sanitizeForFirestore(window.state)
        }, { merge: true }).then(() => {
            hasPendingCloudSync = false;
        }).catch(() => {
            hasPendingCloudSync = true;
        });
    }
}
window.addEventListener('pagehide', flushPendingSync);

window.saveProfileConfiguredToCloud = async function () {
    if (!currentUser) return;
    try {
        const userDocRef = doc(db, 'users', currentUser.uid);
        await setDoc(userDocRef, {
            profileConfigured: true,
            updatedAt: new Date().toISOString(),
            lastUpdatedBy: mySessionId,
            lastUpdatedByDevice: myDeviceId
        }, { merge: true });
        console.log('✅ Saved profileConfigured: true to Firestore for user:', currentUser.uid);
    } catch (err) {
        console.warn('Failed to save profileConfigured to Firestore:', err);
    }
};

window.saveTourSeenToCloud = async function () {
    if (!currentUser) return;
    try {
        const userDocRef = doc(db, 'users', currentUser.uid);
        await setDoc(userDocRef, {
            tourSeen: true,
            updatedAt: new Date().toISOString(),
            lastUpdatedBy: mySessionId,
            lastUpdatedByDevice: myDeviceId
        }, { merge: true });
        console.log('✅ Saved tourSeen: true to Firestore for user:', currentUser.uid);
    } catch (err) {
        console.warn('Failed to save tourSeen to Firestore:', err);
    }
};

// When switching back to this tab (especially on mobile waking up), refresh if needed
document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
        flushPendingSync();
    } else if (currentUser) {
        if (hasPendingCloudSync && navigator.onLine) {
            window.triggerCloudSync(false, true);
        } else if (navigator.onLine) {
            const userDocRef = doc(db, 'users', currentUser.uid);
            getDoc(userDocRef).then(snap => {
                if (hasPendingCloudSync || cloudSyncTimer) return;
                if (snap.exists()) {
                    const data = snap.data();
                    if (data && data.state && data.lastUpdatedByDevice !== myDeviceId && data.stateUpdatedBy !== mySessionId) {
                        const sig = getCloudStateSignature(data);
                        if (sig && sig === lastAppliedStateSignature) return;
                        lastAppliedStateSignature = sig;
                        if (window.applyCloudState) {
                            window.applyCloudState(data.state, false);
                        }
                    }
                }
            }).catch(() => { });
        }
    }
});

document.addEventListener('click', (e) => {
    const pill = document.getElementById('userProfilePill');
    const dropdown = document.getElementById('userDropdown');
    if (pill && dropdown && !pill.contains(e.target)) {
        dropdown.classList.add('hidden');
    }
});

// ==========================================
// Admin Direct Notifications & Messaging Engine (v5.5.0)
// ==========================================

let unsubscribeNotifications = null;
let userNotifications = [];
const seenNotificationIds = new Set();

function setupRealtimeNotificationsListener(user) {
    if (unsubscribeNotifications) {
        unsubscribeNotifications();
        unsubscribeNotifications = null;
    }
    try {
        const notifColRef = collection(db, 'users', user.uid, 'notifications');
        const q = query(notifColRef, orderBy('createdAt', 'desc'));

        unsubscribeNotifications = onSnapshot(q, (snapshot) => {
            userNotifications = [];
            let unreadCount = 0;
            let latestNewUnread = null;

            snapshot.forEach((docSnap) => {
                const notif = {
                    id: docSnap.id,
                    ...docSnap.data()
                };
                userNotifications.push(notif);
                if (!notif.read) {
                    unreadCount++;
                    if (!seenNotificationIds.has(notif.id)) {
                        seenNotificationIds.add(notif.id);
                        if (!latestNewUnread) {
                            latestNewUnread = notif;
                        }
                    }
                }
            });

            updateNotificationBadge(unreadCount);
            renderNotificationsModalList();

            // Pop up if a new unread admin message arrives
            if (latestNewUnread) {
                showAdminMessagePopup(latestNewUnread);
            }
        }, (err) => {
            console.warn('Notifications snapshot error:', err);
        });
    } catch (err) {
        console.warn('Could not setup notifications listener:', err);
    }
}

function updateNotificationBadge(unreadCount) {
    if (typeof unreadCount !== 'number') {
        unreadCount = userNotifications.filter(n => !n.read).length;
    }
    const periodUnread = (typeof window.getPeriodUnreadCount === 'function') ? window.getPeriodUnreadCount() : 0;
    const totalUnread = unreadCount + periodUnread;
    const badge = document.getElementById('unreadNotifBadge');
    if (badge) {
        if (totalUnread > 0) {
            badge.textContent = totalUnread > 9 ? '9+' : totalUnread;
            badge.classList.remove('hidden');
        } else {
            badge.classList.add('hidden');
        }
    }
    const toolsBadge = document.getElementById('toolsUnreadNotifBadge');
    if (toolsBadge) {
        if (totalUnread > 0) {
            toolsBadge.textContent = `${totalUnread} ใหม่`;
            toolsBadge.classList.remove('hidden');
        } else {
            toolsBadge.classList.add('hidden');
        }
    }
}
window.updateNotificationBadge = updateNotificationBadge;

function showAdminMessagePopup(notif) {
    const modal = document.getElementById('adminMessagePopupModal');
    if (!modal) return;

    const titleEl = document.getElementById('adminPopupTitle');
    const msgEl = document.getElementById('adminPopupMessage');
    const senderEl = document.getElementById('adminPopupSender');
    const timeEl = document.getElementById('adminPopupTime');
    const btnAck = document.getElementById('btnAckAdminMessage');

    if (titleEl) titleEl.textContent = notif.title || 'โดย BenzNova';
    if (msgEl) msgEl.textContent = notif.message || '';
    if (senderEl) senderEl.textContent = 'โดย BenzNova';
    if (timeEl) {
        const d = notif.createdAt ? new Date(notif.createdAt) : new Date();
        timeEl.textContent = d.toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' });
    }
    if (btnAck) {
        btnAck.onclick = () => {
            window.markNotificationAsRead(notif.id);
            window.closeAdminMessagePopup();
        };
    }

    modal.classList.remove('hidden');
}

window.closeAdminMessagePopup = function () {
    const modal = document.getElementById('adminMessagePopupModal');
    if (modal) modal.classList.add('hidden');
};

window.openUserNotificationsModal = function () {
    const modal = document.getElementById('userNotificationsModal');
    if (!modal) return;
    modal.classList.remove('hidden');
    renderNotificationsModalList();
};

window.closeUserNotificationsModal = function () {
    const modal = document.getElementById('userNotificationsModal');
    if (!modal) return;
    modal.classList.add('hidden');
};

function renderNotificationsModalList() {
    const container = document.getElementById('userNotificationsListContainer');
    if (!container) return;

    let periodHtml = '';
    if (typeof window.renderPeriodNotificationItem === 'function') {
        periodHtml = window.renderPeriodNotificationItem() || '';
    }

    if (!currentUser) {
        if (periodHtml) {
            container.innerHTML = periodHtml + `
                <div class="py-6 text-center text-slate-400 space-y-1.5 border-t border-slate-200 dark:border-slate-700 mt-2">
                    <span class="text-2xl block">🔐</span>
                    <p class="text-xs">เข้าสู่ระบบด้วย Google เพื่อรับการแจ้งเตือนจากผู้ดูแลระบบ</p>
                </div>
            `;
            return;
        }
        container.innerHTML = `
            <div class="py-10 text-center text-slate-400 space-y-2">
                <span class="text-3xl block">🔐</span>
                <p>กรุณาเข้าสู่ระบบด้วย Google เพื่อรับการแจ้งเตือน</p>
            </div>
        `;
        return;
    }

    if (userNotifications.length === 0) {
        if (periodHtml) {
            container.innerHTML = periodHtml;
            return;
        }
        container.innerHTML = `
            <div class="py-10 text-center text-slate-400 space-y-2">
                <span class="text-3xl block">📭</span>
                <p>ยังไม่มีข้อความหรือการแจ้งเตือนในขณะนี้</p>
            </div>
        `;
        return;
    }

    container.innerHTML = periodHtml + userNotifications.map(n => {
        const d = n.createdAt ? new Date(n.createdAt) : new Date();
        const dateStr = d.toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' });
        const isUnread = !n.read;

        return `
            <div class="p-3.5 rounded-2xl ${isUnread ? 'bg-purple-500/10 border-purple-500/30 dark:bg-purple-500/15' : 'bg-slate-50 dark:bg-slate-700/40 border-slate-200/80 dark:border-slate-700'} border space-y-2 transition">
                <div class="flex items-center justify-between gap-2">
                    <div class="flex items-center gap-2">
                        <span class="text-lg">📢</span>
                        <div>
                            <h4 class="font-bold text-xs sm:text-sm text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                                <span>${n.title || 'โดย BenzNova'}</span>
                                ${isUnread ? '<span class="text-[9px] bg-rose-500 text-white font-black px-1.5 py-0.2 rounded-full">ใหม่</span>' : ''}
                            </h4>
                            <span class="text-[10px] text-slate-400">${dateStr} • โดย BenzNova</span>
                        </div>
                    </div>
                    ${isUnread ? `
                        <button type="button" onclick="markNotificationAsRead('${n.id}')" class="px-2.5 py-1 rounded-xl bg-purple-600 hover:bg-purple-700 text-white text-xs font-bold transition shadow-xs">
                            ✓ รับทราบ
                        </button>
                    ` : `
                        <span class="text-[10px] text-slate-400">อ่านแล้ว</span>
                    `}
                </div>
                <p class="text-xs text-slate-700 dark:text-slate-200 whitespace-pre-wrap leading-relaxed">${n.message || ''}</p>
            </div>
        `;
    }).join('');
}

window.renderNotificationsModalList = renderNotificationsModalList;

window.markNotificationAsRead = async function (notifId) {
    if (!currentUser || !notifId) return;
    try {
        const notifDocRef = doc(db, 'users', currentUser.uid, 'notifications', notifId);
        await updateDoc(notifDocRef, { read: true });
        const target = userNotifications.find(n => n.id === notifId);
        if (target) target.read = true;
        const unreadCount = userNotifications.filter(n => !n.read).length;
        updateNotificationBadge(unreadCount);
        renderNotificationsModalList();
    } catch (err) {
        console.error('Failed to mark notification as read:', err);
    }
};

window.markAllNotificationsAsRead = async function () {
    if (!currentUser) return;
    const unread = userNotifications.filter(n => !n.read);
    for (const n of unread) {
        try {
            const notifDocRef = doc(db, 'users', currentUser.uid, 'notifications', n.id);
            await updateDoc(notifDocRef, { read: true });
            n.read = true;
        } catch (err) {
            console.error('Failed to mark notif read:', err);
        }
    }
    updateNotificationBadge(0);
    renderNotificationsModalList();
};

window.firebaseDb = db;
window.firestoreCollection = collection;
window.firestoreAddDoc = addDoc;

// ==========================================
// Global AI Food Cloud Cache Engine (v5.8.5)
// ==========================================
window.fetchAiFoodCacheFromCloud = async function(docId) {
    if (!docId) return null;
    try {
        const docRef = doc(db, 'ai_food_cache', docId);
        const snap = await getDoc(docRef);
        if (snap.exists()) {
            const data = snap.data();
            try {
                updateDoc(docRef, {
                    hitCount: (Number(data.hitCount) || 1) + 1,
                    lastAccessedAt: new Date().toISOString()
                }).catch(() => {});
            } catch (e) {}
            return data;
        }
    } catch (err) {
        console.warn('Cloud food cache lookup error:', err);
    }
    return null;
};

window.saveAiFoodCacheToCloud = async function(docId, data) {
    if (!docId || !data) return false;
    try {
        const docRef = doc(db, 'ai_food_cache', docId);
        await setDoc(docRef, {
            ...sanitizeForFirestore(data),
            hitCount: 1,
            createdAt: new Date().toISOString(),
            lastAccessedAt: new Date().toISOString(),
            contributedBy: window.currentUser ? window.currentUser.uid : 'anonymous'
        }, { merge: true });
        return true;
    } catch (err) {
        console.warn('Cloud food cache save error:', err);
        return false;
    }
};



// ==========================================
// Safe Backup & Recovery Engine (v5.8.1)
// ==========================================
window.exportUserDataBackup = function () {
    try {
        const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(window.state || {}, null, 2));
        const dlAnchorElem = document.createElement('a');
        const todayStr = (window.getTodayStr && window.getTodayStr()) || new Date().toISOString().split('T')[0];
        dlAnchorElem.setAttribute("href", dataStr);
        dlAnchorElem.setAttribute("download", `novafit_backup_${todayStr}.json`);
        dlAnchorElem.click();
        if (window.showToast) window.showToast('💾 ส่งออกไฟล์สำรองข้อมูลเรียบร้อย');
    } catch (e) {
        alert('ส่งออกข้อมูลไม่สำเร็จ: ' + e.message);
    }
};

window.restoreUserDataBackup = function (jsonString) {
    if (window.showMiniLoader) window.showMiniLoader('กำลังนำเข้าข้อมูลสำรอง...');
    try {
        const parsed = typeof jsonString === 'string' ? JSON.parse(jsonString) : jsonString;
        if (!parsed || typeof parsed !== 'object') throw new Error('ไฟล์ข้อมูลไม่ถูกต้อง');
        if (window.applyCloudState) {
            window.applyCloudState(parsed);
        }
        if (window.triggerCloudSync) {
            window.triggerCloudSync(true);
        }
        if (window.showToast) window.showToast('✅ กู้คืนข้อมูลสำเร็จเรียบร้อย');
        return true;
    } catch (e) {
        alert('กู้คืนข้อมูลไม่สำเร็จ: ' + e.message);
        return false;
    } finally {
        setTimeout(() => {
            if (window.hideMiniLoader) window.hideMiniLoader();
        }, 400);
    }
};

// ==========================================
// 🔔 WEB PUSH & FCM TOKEN SYNCHRONIZATION (v5.9.10)
// ==========================================
let unsubscribeBroadcasts = null;
let isFirstBroadcastSnapshot = true;
const seenBroadcastIds = new Set();

function setupRealtimePushBroadcastsListener() {
    if (unsubscribeBroadcasts) {
        unsubscribeBroadcasts();
        unsubscribeBroadcasts = null;
    }

    try {
        const broadcastsCol = collection(db, 'push_broadcasts');
        const q = query(broadcastsCol, orderBy('sentAt', 'desc'), limit(10));

        unsubscribeBroadcasts = onSnapshot(q, (snapshot) => {
            if (isFirstBroadcastSnapshot) {
                // First snapshot on connection: record all existing documents as seen so we don't spam
                snapshot.forEach(docSnap => seenBroadcastIds.add(docSnap.id));
                isFirstBroadcastSnapshot = false;
                console.log('📡 Push broadcasts listener ready, indexed existing docs:', seenBroadcastIds.size);
                return;
            }

            snapshot.docChanges().forEach((change) => {
                if (change.type === 'added' && !seenBroadcastIds.has(change.doc.id)) {
                    seenBroadcastIds.add(change.doc.id);
                    const data = change.doc.data();
                    if (data) {
                        const audience = data.audience || 'all';
                        const isMember = !!currentUser;
                        if (audience === 'google' && !isMember) return;
                        if (audience === 'guest' && isMember) return;

                        console.log('📢 Received real-time push broadcast (delivered natively via Web Push):', data.title, data.body);
                        // Do not trigger testLocalNotification here: native Web Push from Cloud Functions handles delivery cleanly without duplicates
                    }
                }
            });
        }, (err) => {
            console.warn('Push broadcasts listener error:', err);
        });
    } catch (e) {
        console.warn('Could not setup push broadcast listener:', e);
    }
}
window.setupRealtimePushBroadcastsListener = setupRealtimePushBroadcastsListener;

// Initialize broadcast listener immediately on load
setupRealtimePushBroadcastsListener();

const VAPID_PUBLIC_KEY = "BH7nccKTKkAp3vI6Da6DcZgviPRkCl4YFtY5nMewhH6hxDeewB8X6lfTHGMHqhimFZAxFtiDqu_LkbH1UpSd9kw";

function urlB64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - base64String.length % 4) % 4);
    const base64 = (base64String + padding).replace(/\-/g, '+').replace(/_/g, '/');
    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; ++i) {
        outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
}

window.syncPushTokenToCloud = async function (explicitPermission) {
    if (!navigator.onLine) return;
    try {
        const permission = explicitPermission || (typeof Notification !== 'undefined' ? Notification.permission : 'default');
        const tokenDocRef = doc(db, 'fcm_tokens', myDeviceId);

        const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
        const isAndroid = /android/i.test(navigator.userAgent);
        const isPwa = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;

        // Obtain real Web Push subscription from Apple APNs / Google FCM
        let pushSub = null;
        if (permission === 'granted' && 'serviceWorker' in navigator) {
            try {
                const reg = await navigator.serviceWorker.ready;
                if (reg.pushManager) {
                    let sub = await reg.pushManager.getSubscription();
                    if (!sub) {
                        sub = await reg.pushManager.subscribe({
                            userVisibleOnly: true,
                            applicationServerKey: urlB64ToUint8Array(VAPID_PUBLIC_KEY)
                        });
                    }
                    if (sub) {
                        pushSub = JSON.parse(JSON.stringify(sub));
                        console.log('✅ Real Web Push subscription obtained for device:', myDeviceId);
                    }
                }
            } catch (subErr) {
                console.warn('pushManager subscription note/error:', subErr);
            }
        }

        const payload = {
            deviceId: myDeviceId,
            sessionId: mySessionId,
            permission: permission,
            platform: isIos ? 'ios' : isAndroid ? 'android' : 'desktop',
            isPwa: isPwa,
            isAppleWatchEligible: isIos,
            userId: currentUser ? currentUser.uid : null,
            userEmail: currentUser ? currentUser.email : null,
            userDisplayName: (window.state && window.state.userDisplayName) || (currentUser && currentUser.displayName) || 'Guest',
            isMember: !!currentUser,
            fcmToken: `fcm_${myDeviceId}`,
            pushSubscription: pushSub,
            userAgent: navigator.userAgent,
            notificationPreferences: (window.state && window.state.notificationPreferences) || {
                breakfast: true,
                lunch: true,
                dinner: true,
                streakSaver: true,
                hydration: true
            },
            updatedAt: new Date().toISOString()
        };

        await setDoc(tokenDocRef, payload, { merge: true });
        console.log('🔔 Push token & subscription synchronized with cloud:', permission, myDeviceId);
    } catch (err) {
        console.warn('syncPushTokenToCloud skipped/failed:', err);
    }
};
