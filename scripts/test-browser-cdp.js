#!/usr/bin/env node

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const PORT = 8195;
const CURRENT_VERSION = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'version.json'), 'utf8')).version;

const server = http.createServer((req, res) => {
    let filePath = path.join(PUBLIC_DIR, req.url.split('?')[0]);
    if (filePath.endsWith(path.sep) || req.url === '/') {
        filePath = path.join(PUBLIC_DIR, 'index.html');
    }
    const ext = path.extname(filePath).toLowerCase();
    const mimeTypes = {
        '.html': 'text/html',
        '.js': 'application/javascript',
        '.css': 'text/css',
        '.json': 'application/json',
        '.svg': 'image/svg+xml'
    };

    fs.readFile(filePath, (err, content) => {
        if (err) {
            res.writeHead(404);
            res.end('Not found');
        } else {
            res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'text/plain' });
            res.end(content);
        }
    });
});

server.listen(PORT, async () => {
    console.log(`Test server running at http://localhost:${PORT}`);

    let chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    if (process.platform === 'win32') {
        const winChromePaths = [
            'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
            'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
            'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
            'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
        ];
        chromePath = winChromePaths.find(p => fs.existsSync(p)) || 'chrome';
    }
    const testUserDataDir = path.join(require('os').tmpdir(), 'novafit-chrome-test');
    try { fs.rmSync(testUserDataDir, { recursive: true, force: true }); } catch (e) {}
    const chrome = spawn(chromePath, [
        '--headless=new',
        '--disable-gpu',
        '--remote-debugging-port=9227',
        `--user-data-dir=${testUserDataDir}`,
        '--no-first-run',
        '--no-default-browser-check',
        `http://localhost:${PORT}`
    ]);

    const httpGet = (url) => new Promise((resolve, reject) => {
        http.get(url, (res) => {
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => resolve(JSON.parse(data)));
        }).on('error', reject);
    });

    try {
        let targets = null;
        for (let attempt = 0; attempt < 25; attempt++) {
            await new Promise(r => setTimeout(r, 400));
            try {
                targets = await httpGet('http://127.0.0.1:9227/json');
                if (targets && targets.length > 0) break;
            } catch (e) {}
        }
        if (!targets || !Array.isArray(targets)) {
            throw new Error('Chrome remote debugging did not respond at http://127.0.0.1:9227/json');
        }
        const pageTarget = targets.find(t => t.type === 'page' && t.url.includes(PORT.toString()));
        if (!pageTarget || !pageTarget.webSocketDebuggerUrl) {
            throw new Error('No page target found for http://localhost:' + PORT);
        }

        const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => {
            ws.onopen = resolve;
            ws.onerror = reject;
        });

        let msgId = 1;
        const sendCdp = (method, params = {}) => new Promise((resolve, reject) => {
            const id = msgId++;
            const handler = (evt) => {
                const res = JSON.parse(evt.data);
                if (res.id === id) {
                    ws.removeEventListener('message', handler);
                    if (res.error) reject(res.error);
                    else resolve(res.result);
                }
            };
            ws.addEventListener('message', handler);
            ws.send(JSON.stringify({ id, method, params }));
        });

        const evalJs = async (expr, retries = 3) => {
            try {
                const res = await sendCdp('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
                if (res.exceptionDetails) {
                    console.error('JS EVAL ERROR:', res.exceptionDetails);
                }
                return res.result ? res.result.value : null;
            } catch (err) {
                if (retries > 0 && err && err.message && err.message.includes('Execution context was destroyed')) {
                    await new Promise(r => setTimeout(r, 400));
                    return evalJs(expr, retries - 1);
                }
                throw err;
            }
        };

        // Enable Page & Runtime and navigate to ensure fresh lifecycle
        await sendCdp('Page.enable');
        await sendCdp('Runtime.enable');
        await sendCdp('Page.navigate', { url: `http://localhost:${PORT}/` });

        // Wait for page load and initialization
        for (let i = 0; i < 50; i++) {
            try {
                const ready = await evalJs('document.readyState === "complete" && !!document.getElementById("btnToolsProfileSettings")');
                if (ready) break;
            } catch (e) {}
            await new Promise(r => setTimeout(r, 250));
        }
        await new Promise(r => setTimeout(r, 600));

        // Test 1: Check Header Profile Drawer Button
        console.log('DEBUG URL:', await evalJs('location.href'), 'readyState:', await evalJs('document.readyState'));
        console.log('--- Test 1: Header Profile Drawer Button ---');
        const hasHeaderBtn = await evalJs('!!document.getElementById("btnToolsProfileSettings")');
        console.log('Header profile settings button exists:', hasHeaderBtn);
        if (!hasHeaderBtn) throw new Error('Missing #btnHeaderProfileSettings');

        // Test 2: Check Old Section 2 (Compact Profile Strip) is Removed from Main Screen
        console.log('--- Test 2: Old Profile Strip Removed ---');
        const oldStripInMain = await evalJs('!!document.querySelector("main section[onclick*=\\"openProfileSettingsModal\\"]")');
        console.log('Old profile strip in main screen exists:', oldStripInMain);
        if (oldStripInMain) throw new Error('Old section 2 profile strip is still in main screen!');

        // Test 3: Open Profile Settings Modal & Verify Inputs are NOT hidden
        console.log('--- Test 3: Open Profile Settings Drawer ---');
        await evalJs('openProfileSettingsModal()');
        await evalJs('new Promise(r => setTimeout(r, 350))');
        const modalOpenClass = await evalJs('document.getElementById("profileSettingsModal").classList.contains("modal-open")');
        const settingsBodyHidden = await evalJs('document.getElementById("settingsCollapseBody").classList.contains("hidden")');
        const numWeightVal = await evalJs('document.getElementById("numWeight").value');
        console.log('Modal has .modal-open:', modalOpenClass);
        console.log('settingsCollapseBody is hidden:', settingsBodyHidden);
        console.log('numWeight input value:', numWeightVal);
        if (!modalOpenClass || settingsBodyHidden) throw new Error('Profile drawer failed to open or body is hidden');

        // Test 4: Live Input Sync in Drawer
        console.log('--- Test 4: Live Input Sync & Calculation ---');
        await evalJs('syncProfileInput("weight", 70)');
        const updatedWeight = await evalJs('state.profile.weight');
        const targetCalText = await evalJs('document.getElementById("resTargetCal").textContent');
        console.log('Updated state weight:', updatedWeight);
        console.log('Updated Target Calories text:', targetCalText);
        if (updatedWeight !== 70) throw new Error('Profile weight not updated');

        // Test 5: Close Profile Drawer
        console.log('--- Test 5: Close Profile Drawer ---');
        await evalJs('closeProfileSettingsModal()');
        await new Promise(r => setTimeout(r, 450));
        const modalHidden = await evalJs('document.getElementById("profileSettingsModal").classList.contains("hidden")');
        console.log('Profile modal hidden after close:', modalHidden);
        if (!modalHidden) throw new Error('Profile modal did not close');

        // Test 6: Weekly Analytics Past Date Click & Return to Today
        console.log('--- Test 6: Weekly Analytics Date Selection ---');
        const todayStr = await evalJs('getTodayStr()');
        console.log('Today ISO date:', todayStr);

        // Click past date (shift -2 days)
        await evalJs('shiftDate(-2)');
        await evalJs('new Promise(r => setTimeout(r, 200))');
        const selectedPastDate = await evalJs('state.selectedDate');
        const returnBannerHidden = await evalJs('document.getElementById("analyticsReturnToTodayBanner").classList.contains("hidden")');
        const topPastBannerHidden = await evalJs('document.getElementById("pastDateAlertBanner").classList.contains("hidden")');
        const weekBarsCount = await evalJs('document.getElementById("weekHistoryBar").children.length');
        console.log('Selected date after shift -2:', selectedPastDate);
        console.log('Analytics return banner visible (not hidden):', !returnBannerHidden);
        console.log('Top date alert banner visible (not hidden):', !topPastBannerHidden);
        console.log('Week bars count (still 7 days):', weekBarsCount);
        if (returnBannerHidden || topPastBannerHidden || weekBarsCount !== 7) {
            throw new Error('Past date UX failed: banners not shown or 7 days broken');
        }

        // Test 7: Click "Return to Today"
        console.log('--- Test 7: Return to Today ---');
        await evalJs('goToToday()');
        await evalJs('new Promise(r => setTimeout(r, 200))');
        const returnDate = await evalJs('state.selectedDate');
        const returnBannerHiddenAfter = await evalJs('document.getElementById("analyticsReturnToTodayBanner").classList.contains("hidden")');
        console.log('Date after goToToday():', returnDate);
        console.log('Return banner hidden after returning to today:', returnBannerHiddenAfter);
        if (returnDate !== todayStr || !returnBannerHiddenAfter) {
            throw new Error('Failed to return to today');
        }

        // Test 8: Fluid Accordion Toggle
        console.log('--- Test 8: Accordion Section Animation ---');
        await evalJs('toggleCardSection("section_water")');
        const waterCollapsed = await evalJs('document.getElementById("body_section_water").classList.contains("is-collapsed")');
        const waterChevronRotated = await evalJs('document.getElementById("icon_section_water").classList.contains("icon-collapsed")');
        console.log('Water section has .is-collapsed:', waterCollapsed);
        console.log('Water chevron has .icon-collapsed:', waterChevronRotated);
        if (!waterCollapsed || !waterChevronRotated) {
            throw new Error('Accordion collapsible failed');
        }

        // Test 9: Mobile Viewport Stability (Workout Collapsed & Food Search Permanently Open)
        console.log('--- Test 9: Mobile Viewport Stability (Workout Collapsed & Food Search Permanently Open) ---');
        await evalJs('if (typeof window.setMobileHealthTab === "function") window.setMobileHealthTab("all", { scrollToTop: false });');
        await evalJs('toggleCardSection("section_workout")');
        await new Promise(r => setTimeout(r, 200));

        const collapseStatus = await evalJs(`(() => {
            const sections = Array.from(document.querySelectorAll('main section'));
            const rects = sections.map(s => {
                const r = s.getBoundingClientRect();
                return {
                    title: s.querySelector('h2, h3')?.textContent?.trim()?.slice(0, 25) || '',
                    height: Math.round(r.height),
                    visible: r.height > 0 && r.width > 0
                };
            });
            const allVisible = rects.every(r => r.visible);
            const foodBody = document.getElementById('body_section_food_search');
            const workoutBody = document.getElementById('body_section_workout');
            const foodCard = foodBody.parentElement;
            const workoutCard = workoutBody.parentElement;

            return {
                allVisible,
                rects,
                foodBodyHidden: foodBody.classList.contains('hidden') || foodBody.classList.contains('is-collapsed'),
                workoutBodyHidden: workoutBody.classList.contains('hidden') || workoutBody.classList.contains('is-collapsed'),
                foodCardHeight: Math.round(foodCard.getBoundingClientRect().height),
                workoutCardHeight: Math.round(workoutCard.getBoundingClientRect().height),
                hasHorizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth
            };
        })()`);

        console.log('All sections remain visible after collapse:', collapseStatus.allVisible);
        console.log('Food search body hidden (should be false - permanently open):', collapseStatus.foodBodyHidden);
        console.log('Workout body hidden (should be true):', collapseStatus.workoutBodyHidden);
        console.log('Food card height:', collapseStatus.foodCardHeight);
        console.log('Workout card collapsed height:', collapseStatus.workoutCardHeight);
        console.log('Has horizontal overflow:', collapseStatus.hasHorizontalOverflow);

        if (!collapseStatus.allVisible || collapseStatus.foodBodyHidden || !collapseStatus.workoutBodyHidden || collapseStatus.hasHorizontalOverflow) {
            throw new Error('Mobile collapse stability test failed: sections clipped or overflowed');
        }
        await evalJs('if (typeof window.setMobileHealthTab === "function") window.setMobileHealthTab("today", { scrollToTop: false });');

        // Test 10: Zero-contents Architecture & Responsive Desktop Sync
        console.log('--- Test 10: Zero-contents Architecture & Responsive Desktop Sync ---');
        const contentsCount = await evalJs('document.querySelectorAll(".contents").length');
        console.log('Count of .contents elements in DOM (should be 0):', contentsCount);
        if (contentsCount !== 0) {
            throw new Error('Found .contents elements in DOM! Must be 0.');
        }

        // Test desktop layout sync
        await evalJs('(() => { Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true }); syncResponsiveLayout(); })()');
        const desktopLeftCount = await evalJs('document.getElementById("colDesktopLeft").children.length');
        const desktopRightCount = await evalJs('document.getElementById("colDesktopRight").children.length');
        console.log('Desktop left column card count:', desktopLeftCount);
        console.log('Desktop right column card count:', desktopRightCount);
        if (desktopLeftCount !== 4 || desktopRightCount !== 4) {
            throw new Error(`Desktop sync failed: Left=${desktopLeftCount}, Right=${desktopRightCount}`);
        }

        // Restore mobile layout
        await evalJs('(() => { Object.defineProperty(window, "innerWidth", { value: 390, configurable: true }); syncResponsiveLayout(); })()');
        const mobileCardCount = await evalJs('document.getElementById("colDesktopLeft").children.length');
        console.log('Mobile column card count (should be 8):', mobileCardCount);
        if (mobileCardCount !== 8) {
            throw new Error(`Mobile restore failed: Count=${mobileCardCount}`);
        }

        // Test 11: Automatic Breakfast Rollover on Date Change & New Day
        console.log('--- Test 11: Automatic Breakfast Rollover on Date Change & New Day ---');
        // Set meal to dinner first
        await evalJs('setActiveMeal("dinner")');
        let currentMeal = await evalJs('state.activeMeal');
        console.log('Active meal set to dinner:', currentMeal === 'dinner');
        if (currentMeal !== 'dinner') throw new Error('Failed to set active meal to dinner');

        // Change date to past day - should automatically revert to breakfast
        await evalJs('onDateChange("2026-10-15")');
        currentMeal = await evalJs('state.activeMeal');
        console.log('Active meal after date change to 2026-10-15 (should be breakfast):', currentMeal);
        if (currentMeal !== 'breakfast') throw new Error('Active meal did not reset to breakfast on date change');

        // Set meal to snack, then trigger day rollover
        await evalJs('setActiveMeal("snack")');
        await evalJs('(() => { state.lastActiveDate = "2026-10-18"; checkDayRollover(); })()');
        currentMeal = await evalJs('state.activeMeal');
        const expectedMeal = await evalJs('getDefaultMealByTime()');
        console.log('Active meal after simulated day rollover (should be ' + expectedMeal + '):', currentMeal);
        if (currentMeal !== expectedMeal) throw new Error('Active meal did not reset to ' + expectedMeal + ' on day rollover');

        // Test 12: First-time Visitor Profile Modal Auto-Prompt Logic
        console.log('--- Test 12: First-time Visitor Onboarding Prompt Logic ---');
        // Simulate save & confirm profile settings (v5.9.13 mandatory lock)
        await evalJs('if (typeof saveAndConfirmProfileSettings === "function") saveAndConfirmProfileSettings(); else if (typeof closeProfileSettingsModal === "function") closeProfileSettingsModal();');
        const profilePrompted = await evalJs('localStorage.getItem("novafit_profile_prompted")');
        console.log('novafit_profile_prompted is recorded:', !!profilePrompted);
        if (!profilePrompted) throw new Error('novafit_profile_prompted was not set');

        // Test 13: Universal Food Search across all categories
        console.log('--- Test 13: Universal Food Search Across All Categories ---');
        // First select a specific category
        await evalJs('selectCategory("cat_dessert")');
        let selectedCat = await evalJs('state.selectedCategory');
        console.log('Selected category set to cat_dessert:', selectedCat);

        // Search for "ไข่" (which has items in protein/dishes/street categories, not just dessert)
        await evalJs('onSearchFood("ไข่")');
        const searchResultsCount = await evalJs('document.querySelectorAll("#quickFoodList > div").length');
        const activeSearchCat = await evalJs('state.selectedCategory');
        console.log('Search results count for "ไข่":', searchResultsCount);
        console.log('Category auto-expanded to all:', activeSearchCat === 'all');
        if (searchResultsCount === 0 || activeSearchCat !== 'all') {
            throw new Error(`Universal search failed: count=${searchResultsCount}, cat=${activeSearchCat}`);
        }

        // Clear search using DOM Button #btnClearSearch
        const btnClearExists = await evalJs('!!document.getElementById("btnClearSearch")');
        const isBtnClearVisible = await evalJs('!document.getElementById("btnClearSearch").classList.contains("hidden")');
        const btnClearClasses = await evalJs('document.getElementById("btnClearSearch").className');
        const hasMobileTouchWidth = btnClearClasses.includes('w-11') && btnClearClasses.includes('absolute');

        // Click the actual DOM button #btnClearSearch
        await evalJs('document.getElementById("btnClearSearch").click()');
        const searchInputAfterClear = await evalJs('document.getElementById("foodSearchInput").value');
        const isBtnClearHiddenAfter = await evalJs('document.getElementById("btnClearSearch").classList.contains("hidden")');
        const restoredCat = await evalJs('state.selectedCategory');
        console.log('Clear button verified:', { btnClearExists, isBtnClearVisible, hasMobileTouchWidth, searchInputAfterClear, isBtnClearHiddenAfter, restoredCat });
        if (!btnClearExists || !isBtnClearVisible || !hasMobileTouchWidth || searchInputAfterClear !== '' || !isBtnClearHiddenAfter || restoredCat !== 'cat_dessert') {
            throw new Error('Clear food search button verification failed');
        }

        // Test 14: Quick Meal Picker Modal & Direct Meal Selection
        console.log('--- Test 14: Quick Food Meal Picker Modal ---');
        await evalJs('openFoodMealPicker("ไข่ต้ม", 7, 0.5, 5, 75)');
        await new Promise(r => setTimeout(r, 200));
        const pickerModalVisible = await evalJs('!document.getElementById("foodMealPickerModal").classList.contains("hidden")');
        const pickerTitle = await evalJs('document.getElementById("foodPickerTitle").textContent');
        console.log('Quick meal picker modal visible:', pickerModalVisible);
        console.log('Quick meal picker title:', pickerTitle);
        if (!pickerModalVisible || pickerTitle !== 'ไข่ต้ม') {
            throw new Error('Quick meal picker modal failed to open correctly');
        }

        // Add to dinner via picker
        await evalJs('submitFoodMealPicker("dinner")');
        await new Promise(r => setTimeout(r, 200));
        const lastLog = await evalJs('(() => { const logs = state.logsByDate[state.selectedDate] || []; return logs[logs.length - 1]; })()');
        console.log('Added log meal via picker:', lastLog ? lastLog.meal : null);
        console.log('Added log name via picker:', lastLog ? lastLog.name : null);
        if (!lastLog || lastLog.name !== 'ไข่ต้ม' || lastLog.meal !== 'dinner') {
            throw new Error('Quick meal picker failed to add item to selected meal (dinner)');
        }

        // Test 15: Intermittent Fasting (IF) Timer Engine
        console.log('--- Test 15: Intermittent Fasting (IF) Timer Engine ---');
        // Set plan to 18:6
        await evalJs('setFastingPlan("18:6")');
        let fastingPlan = await evalJs('state.fasting.plan');
        let fastingHours = await evalJs('state.fasting.targetHours');
        console.log('Fasting plan set to 18:6:', fastingPlan === '18:6');
        console.log('Fasting target hours is 18:', fastingHours === 18);
        if (fastingPlan !== '18:6' || fastingHours !== 18) {
            throw new Error(`Fasting plan switch failed: plan=${fastingPlan}, hours=${fastingHours}`);
        }

        // Toggle start fasting
        await evalJs('toggleFastingTimer()');
        let isFastingActive = await evalJs('state.fasting.isFasting');
        let fastingClockText = await evalJs('document.getElementById("fastingTimerClock").textContent');
        console.log('Fasting is active:', isFastingActive);
        console.log('Fasting clock text:', fastingClockText);
        if (!isFastingActive || !fastingClockText) {
            throw new Error('Fasting timer start failed');
        }

        // Test 16: Dynamic Version Badges & Admin Access
        console.log('--- Test 16: Dynamic Version Badges & Admin Access ---');
        const curAppVer = await evalJs('typeof APP_VERSION !== "undefined" ? APP_VERSION : "5.7.0"');
        const headerBadgeText = await evalJs('document.getElementById("headerVersionBadge").textContent');
        const toolsBadgeText = await evalJs('document.getElementById("toolsVersionBadge").textContent');
        console.log('Header version badge text:', headerBadgeText);
        console.log('Tools version badge text:', toolsBadgeText);
        if (!headerBadgeText.includes(curAppVer) || !toolsBadgeText.includes(curAppVer)) {
            throw new Error(`Version badge text mismatch! Header=${headerBadgeText}, Tools=${toolsBadgeText}, Expected=${curAppVer}`);
        }

        // Test 17: IF Collapsible Tab Accordion & Mobile Scroll Clamping
        console.log('--- Test 17: IF Collapsible Tab Accordion & Mobile Scroll Clamping ---');
        await evalJs('toggleFastingCollapse(true)');
        let isBodyHidden = await evalJs('document.getElementById("fastingPanelBody").classList.contains("hidden")');
        let chevronText = await evalJs('document.getElementById("fastingChevron").textContent');
        let collapsedStorage = await evalJs('localStorage.getItem("novafit_fasting_collapsed")');
        console.log('Fasting body hidden on collapse:', isBodyHidden);
        console.log('Fasting chevron text:', chevronText);
        console.log('Fasting collapsed in storage:', collapsedStorage);
        if (!isBodyHidden || chevronText !== '▼' || collapsedStorage !== 'true') {
            throw new Error('Fasting collapse test failed');
        }

        // Expand back
        await evalJs('toggleFastingCollapse(false)');
        let isBodyVisible = await evalJs('!document.getElementById("fastingPanelBody").classList.contains("hidden")');
        console.log('Fasting body expanded on toggle:', isBodyVisible);
        if (!isBodyVisible) {
            throw new Error('Fasting expand test failed');
        }

        // Test Real Header Click Collapse & Expand on IF panel
        await new Promise(r => setTimeout(r, 200));
        await evalJs('document.getElementById("fastingTimerHeader").click()');
        let clickCollapsed = await evalJs('document.getElementById("fastingPanelBody").classList.contains("hidden")');
        console.log('Fasting header click collapsed:', clickCollapsed);
        if (!clickCollapsed) {
            throw new Error('Clicking fastingTimerHeader failed to collapse');
        }

        await new Promise(r => setTimeout(r, 200));
        await evalJs('document.getElementById("fastingTimerHeader").click()');
        let clickExpanded = await evalJs('!document.getElementById("fastingPanelBody").classList.contains("hidden")');
        console.log('Fasting header click re-expanded:', clickExpanded);
        if (!clickExpanded) {
            throw new Error('Clicking fastingTimerHeader failed to re-expand');
        }

        // Test Food Menu Permanently Open & Safe on Click (Zero Freeze Architecture)
        const isFoodHidden = await evalJs('document.getElementById("body_section_food_search").classList.contains("hidden")');
        console.log('Food menu is permanently open (hidden === false):', !isFoodHidden);
        if (isFoodHidden) {
            throw new Error('Food search menu should remain permanently open');
        }

        // Clicking food search card header must safely remain open without freezing or collapsing
        await evalJs('document.querySelector("#card_food_search > div").click()');
        let foodStillOpen = await evalJs('!document.getElementById("body_section_food_search").classList.contains("hidden")');
        console.log('Food menu remains safely open on header click:', foodStillOpen);
        if (!foodStillOpen) {
            throw new Error('Food menu collapsed unexpectedly');
        }

        // Test Meals section accordion collapse & expand with scroll simulation while IF timer is ticking
        await evalJs('window.scrollTo(0, 300)');
        await evalJs('toggleCardSection("section_meals")');
        let mealsHidden = await evalJs('document.getElementById("body_section_meals").classList.contains("is-collapsed")');
        console.log('Meals section collapsed successfully:', mealsHidden);
        if (!mealsHidden) {
            throw new Error('Meals section failed to collapse');
        }

        // Verify scroll clamping on mobile viewport
        const scrollAfter = await evalJs('window.scrollY');
        const maxScrollY = await evalJs('Math.max(0, document.documentElement.scrollHeight - window.innerHeight)');
        console.log('Scroll position after collapse (should be <= maxScrollY):', scrollAfter, 'maxScrollY:', maxScrollY);
        if (scrollAfter > maxScrollY) {
            throw new Error(`Scroll position ${scrollAfter} exceeds maxScrollY ${maxScrollY} (deadlock risk)`);
        }

        // Re-expand meals section
        await new Promise(r => setTimeout(r, 200));
        await evalJs('toggleCardSection("section_meals")');
        let mealsRestored = await evalJs('!document.getElementById("body_section_meals").classList.contains("is-collapsed")');
        console.log('Meals section restored successfully:', mealsRestored);
        if (!mealsRestored) {
            throw new Error('Meals section failed to restore');
        }

        // Test 18: Daily Health Tip Widget & User Notification Bell
        console.log('--- Test 18: Daily Health Tip Widget & User Notification Bell ---');
        const hasTipWidget = await evalJs('!!document.getElementById("dailyHealthTipWidget")');
        const tipTitle = await evalJs('document.getElementById("healthTipTitle").textContent');
        console.log('Health tip widget exists:', hasTipWidget);
        console.log('Current health tip title:', tipTitle);
        if (!hasTipWidget || !tipTitle) {
            throw new Error('Health tip widget missing or empty');
        }

        // Test shuffling health tip
        await evalJs('shuffleHealthTip()');
        const shuffledTitle = await evalJs('document.getElementById("healthTipTitle").textContent');
        console.log('Shuffled health tip title:', shuffledTitle);
        if (!shuffledTitle) {
            throw new Error('Shuffling health tip failed');
        }

        // Test Notification Bell & Inbox Modal
        const hasNotifBtn = await evalJs('!!document.getElementById("btnUserNotifications")');
        console.log('Notification bell button exists in header:', hasNotifBtn);
        if (!hasNotifBtn) {
            throw new Error('Notification bell button missing in header');
        }

        await evalJs('openUserNotificationsModal()');
        const isNotifModalOpen = await evalJs('!document.getElementById("userNotificationsModal").classList.contains("hidden")');
        console.log('Notifications modal open after click:', isNotifModalOpen);
        if (!isNotifModalOpen) {
            throw new Error('User notifications modal open failed');
        }
        await evalJs('closeUserNotificationsModal()');

        // Test 19: Fasting Complete & Celebration Modal
        console.log('--- Test 19: Fasting Complete & Celebration Modal ---');
        const hasFastingModal = await evalJs('!!document.getElementById("fastingCompleteModal")');
        console.log('Fasting Complete Modal exists in DOM:', hasFastingModal);
        if (!hasFastingModal) {
            throw new Error('Fasting Complete Modal element is missing in DOM');
        }

        // Open fasting modal
        await evalJs('openFastingCompleteModal()');
        const isFastingModalOpen = await evalJs('!document.getElementById("fastingCompleteModal").classList.contains("hidden")');
        const durationText = await evalJs('document.getElementById("fastingModalDuration").textContent');
        const modalPlanText = await evalJs('document.getElementById("fastingModalPlanBadge").textContent');
        console.log('Fasting complete modal is visible:', isFastingModalOpen);
        console.log('Fasting duration displayed:', durationText);
        console.log('Fasting plan displayed:', modalPlanText);
        if (!isFastingModalOpen || !durationText || !modalPlanText) {
            throw new Error('Fasting Complete Modal failed to open or populate data');
        }

        // Close fasting complete modal
        await evalJs('closeFastingCompleteModal()');
        const isFastingModalClosed = await evalJs('document.getElementById("fastingCompleteModal").classList.contains("hidden")');
        console.log('Fasting complete modal closed:', isFastingModalClosed);
        if (!isFastingModalClosed) {
            throw new Error('Fasting Complete Modal failed to close');
        }

        // Test 20: Supplements Management (Add, Delete Any, Empty State & Restore Defaults)
        console.log('--- Test 20: Supplement Management (Add, Delete Any & Restore Defaults) ---');
        await evalJs('renderSupplements()');
        const initialSuppCount = await evalJs('(state.supplementList || []).length');
        console.log('Initial supplement count:', initialSuppCount);

        // Add custom supplement
        await evalJs(`
            state.supplementList.push({
                id: 'supp_test_omega',
                name: 'โอเมก้า 3 พรีเมียม',
                time: 'หลังอาหารเช้า',
                icon: '🐟',
                isCustom: true
            });
            saveState();
            renderSupplements();
        `);
        const afterAddCount = await evalJs('(state.supplementList || []).length');
        console.log('Supplement count after adding:', afterAddCount);
        if (afterAddCount !== initialSuppCount + 1) {
            throw new Error(`Supplement add failed! Expected ${initialSuppCount + 1}, got ${afterAddCount}`);
        }

        // Verify that delete button exists for all items
        const suppContainerHtml = await evalJs('document.getElementById("supplementListContainer").innerHTML');
        if (!suppContainerHtml.includes('deleteSupplement(')) {
            throw new Error('Delete button with deleteSupplement() handler not found in supplement list HTML');
        }

        // Test delete item without confirm prompt mock
        await evalJs(`(() => {
            const origConfirm = window.confirm;
            window.confirm = () => true;
            try {
                deleteSupplement('supp_test_omega');
            } finally {
                window.confirm = origConfirm;
            }
        })()`);
        const afterDeleteCount = await evalJs('(state.supplementList || []).length');
        console.log('Supplement count after deleting test item:', afterDeleteCount);
        if (afterDeleteCount !== initialSuppCount) {
            throw new Error(`Supplement delete failed! Expected ${initialSuppCount}, got ${afterDeleteCount}`);
        }

        // Test delete default item (e.g. first item)
        await evalJs(`(() => {
            const firstId = state.supplementList[0].id;
            const origConfirm = window.confirm;
            window.confirm = () => true;
            try {
                deleteSupplement(firstId);
            } finally {
                window.confirm = origConfirm;
            }
        })()`);
        const afterDelDefaultCount = await evalJs('(state.supplementList || []).length');
        console.log('Supplement count after deleting default item:', afterDelDefaultCount);
        if (afterDelDefaultCount !== initialSuppCount - 1) {
            throw new Error(`Deleting default supplement failed! Expected ${initialSuppCount - 1}, got ${afterDelDefaultCount}`);
        }

        // Test restore default supplements
        await evalJs(`(() => {
            const origConfirm = window.confirm;
            window.confirm = () => true;
            try {
                restoreDefaultSupplements();
            } finally {
                window.confirm = origConfirm;
            }
        })()`);
        const restoredCount = await evalJs('(state.supplementList || []).length');
        console.log('Supplement count after restoreDefaultSupplements:', restoredCount);
        if (restoredCount !== 7) {
            throw new Error(`Restore default supplements failed! Expected 7, got ${restoredCount}`);
        }

        // Test 21: AI Snap & Log Modal, Simulation & Meal Save
        console.log('--- Test 21: AI Snap & Log Modal, Simulation & Meal Save ---');
        const hasAiModal = await evalJs('!!document.getElementById("aiSnapModal")');
        console.log('AI Snap Modal exists in DOM:', hasAiModal);
        if (!hasAiModal) {
            throw new Error('AI Snap Modal element is missing in DOM');
        }

        // Open AI Snap Modal
        await evalJs('openAiSnapModal()');
        const isAiModalOpen = await evalJs('!document.getElementById("aiSnapModal").classList.contains("hidden")');
        console.log('AI Snap Modal is visible:', isAiModalOpen);
        if (!isAiModalOpen) {
            throw new Error('AI Snap Modal failed to open');
        }

        // Test Demo Simulation Render
        await evalJs(`
            renderAiAnalysisResult({
                foodName: 'ข้าวกะเพราหมูสับไข่ดาว (AI Test)',
                servingSize: '1 จาน (350 กรัม)',
                cal: 620,
                p: 26,
                c: 65,
                f: 28,
                ingredients: ['ข้าวสวย', 'หมูสับ', 'ไข่ดาว'],
                healthyTip: 'อร่อยและโปรตีนดี'
            }, true);
        `);

        const isResultVisible = await evalJs('!document.getElementById("aiSnapResultState").classList.contains("hidden")');
        const aiFoodNameVal = await evalJs('document.getElementById("aiResFoodName").value');
        console.log('AI Snap result card visible:', isResultVisible);
        console.log('AI Snap food name populated:', aiFoodNameVal);
        if (!isResultVisible || aiFoodNameVal !== 'ข้าวกะเพราหมูสับไข่ดาว (AI Test)') {
            throw new Error('AI Snap failed to render analysis results');
        }

        // Save AI meal into logs
        const logsBefore = await evalJs('(state.logsByDate[state.selectedDate] || []).length');
        await evalJs('saveAiAnalyzedMeal()');
        const logsAfter = await evalJs('(state.logsByDate[state.selectedDate] || []).length');
        console.log('Logs count before AI save:', logsBefore, 'after:', logsAfter);
        if (logsAfter !== logsBefore + 1) {
            throw new Error(`Saving AI meal failed! Expected ${logsBefore + 1}, got ${logsAfter}`);
        }

        const savedAiItem = await evalJs('state.logsByDate[state.selectedDate].find(m => m.name === "ข้าวกะเพราหมูสับไข่ดาว (AI Test)")');
        console.log('Saved AI item has valid id:', !!(savedAiItem && savedAiItem.id));
        if (!savedAiItem || !savedAiItem.id) {
            throw new Error('AI saved item must have a valid id');
        }

        // Test changing meal category on the saved AI item
        await evalJs(`changeMealCategory('${savedAiItem.id}', 'dinner')`);
        const itemMealAfter = await evalJs(`state.logsByDate[state.selectedDate].find(m => m.id === '${savedAiItem.id}').meal`);
        console.log('Saved AI item meal changed to dinner:', itemMealAfter === 'dinner');
        if (itemMealAfter !== 'dinner') {
            throw new Error('Failed to change meal category on AI item');
        }

        // Test deleting the saved AI item
        await evalJs(`removeFoodItem('${savedAiItem.id}')`);
        const logsAfterDelete = await evalJs('(state.logsByDate[state.selectedDate] || []).length');
        console.log('Logs count after deleting AI item:', logsAfterDelete);
        if (logsAfterDelete !== logsBefore) {
            throw new Error(`Failed to delete AI item with id ${savedAiItem.id}`);
        }

        // Test 22: AI Snap Anti-Abuse, Rate Limiting (15/day) & UAT Unlimited Bypass
        console.log('--- Test 22: AI Snap Anti-Abuse, Quotas & UAT Environment Bypass ---');
        const isUatEnv = await evalJs('isUatEnvironment()');
        console.log('Current testing environment is detected as UAT/Localhost:', isUatEnv);
        if (!isUatEnv) {
            throw new Error('Localhost should be detected as UAT/Dev environment');
        }

        // In UAT environment, isAiQuotaExceeded() must be false even if 20 scans were used
        await evalJs(`(() => {
            const today = getTodayStr();
            state.aiDailyScans = { [today]: 20 };
        })()`);
        const isQuotaExceededOnUat = await evalJs('isAiQuotaExceeded()');
        console.log('Is quota exceeded on UAT when usage is 20 (should be false - unlimited):', isQuotaExceededOnUat);
        if (isQuotaExceededOnUat !== false) {
            throw new Error('UAT environment must allow unlimited scans without quota blocks');
        }

        // Quota usage increment check
        const initialUsage = await evalJs('getTodayAiScanUsage()');
        await evalJs('incrementAiScanUsage()');
        const updatedUsage = await evalJs('getTodayAiScanUsage()');
        console.log('AI scan usage incremented:', initialUsage, '->', updatedUsage);
        if (updatedUsage !== initialUsage + 1) {
            throw new Error(`incrementAiScanUsage failed! Expected ${initialUsage + 1}, got ${updatedUsage}`);
        }

        // Test non-UAT simulation: Auth check
        const nonUatAuthCheck = await evalJs(`(() => {
            // Mock non-UAT and logged out
            const origUat = window.isUatEnvironment;
            const origUser = window.currentUser;
            window.isUatEnvironment = () => false;
            window.currentUser = null;
            try {
                openAiSnapModal();
                const authRequiredVisible = !document.getElementById('aiSnapAuthRequiredState').classList.contains('hidden');
                return authRequiredVisible;
            } finally {
                window.isUatEnvironment = origUat;
                window.currentUser = origUser;
            }
        })()`);
        console.log('Non-UAT unauthenticated user is shown Auth Required state:', nonUatAuthCheck);
        if (!nonUatAuthCheck) {
            throw new Error('Non-UAT unauthenticated users must be prompted to log in');
        }

        // Test non-UAT simulation: Daily Quota 15 limit exceeded check
        const nonUatQuotaCheck = await evalJs(`(() => {
            // Mock non-UAT, logged in as normal user, usage >= 15
            const origUat = window.isUatEnvironment;
            const origUser = window.currentUser;
            window.isUatEnvironment = () => false;
            window.currentUser = { email: 'normal_user@example.com' };
            const today = getTodayStr();
            state.aiDailyScans = { [today]: 15 };
            try {
                openAiSnapModal();
                const quotaExceededVisible = !document.getElementById('aiSnapQuotaExceededState').classList.contains('hidden');
                return quotaExceededVisible;
            } finally {
                window.isUatEnvironment = origUat;
                window.currentUser = origUser;
            }
        })()`);
        console.log('Non-UAT user with 15 scans is shown Quota Exceeded state:', nonUatQuotaCheck);
        if (!nonUatQuotaCheck) {
            throw new Error('Non-UAT users with >= 15 scans must be blocked by quota exceeded state');
        }

        await evalJs('closeAiSnapModal()');
        await new Promise(r => setTimeout(r, 350));

        // Test 23: AI Macro Coach & Nutrition Advisory Engine (v5.8.0)
        console.log('--- Test 23: AI Macro Coach & Nutrition Advisory Engine ---');
        const coachSectionExists = await evalJs('!!document.getElementById("card_recommendations")');
        console.log('AI Coach section card exists:', coachSectionExists);
        if (!coachSectionExists) throw new Error('Missing #card_recommendations');

        const coachSubtitle = await evalJs('document.getElementById("recSubtitle").textContent');
        console.log('Coach advice subtitle populated:', !!coachSubtitle);
        if (!coachSubtitle || coachSubtitle.length < 5) throw new Error('AI Coach advice subtitle not populated');

        const macroPillsHtml = await evalJs('document.getElementById("aiCoachMacroPills").innerHTML');
        console.log('Macro gap pills rendered:', macroPillsHtml.includes('โปรตีน'));
        if (!macroPillsHtml.includes('โปรตีน')) throw new Error('AI Coach macro pills must render protein status');

        const recItemsCount = await evalJs('document.querySelectorAll("#smartRecommendationList > div").length');
        console.log('Recommended food items count:', recItemsCount);
        if (recItemsCount === 0) throw new Error('Smart recommendations list must contain candidate foods');

        // Test triggering forceReshuffleRecommendations
        await evalJs('forceReshuffleRecommendations()');
        const statusAfterReshuffle = await evalJs('document.getElementById("aiCoachStatusBadge").textContent');
        console.log('Coach status badge active:', !!statusAfterReshuffle);
        if (!statusAfterReshuffle) throw new Error('AI Coach status badge not active after reshuffle');

        // Test 24: Safe Cloud Sync & Data Merge Integrity (v5.8.1)
        console.log('--- Test 24: Safe Cloud Sync & Non-Destructive Data Merge ---');
        const hasExportFn = await evalJs('typeof window.exportUserDataBackup === "function"');
        console.log('exportUserDataBackup function exists:', hasExportFn);
        if (!hasExportFn) throw new Error('Missing window.exportUserDataBackup');

        const mergeResult = await evalJs(`(() => {
            const mockCloud = {
                logsByDate: {
                    '2026-10-01': [{ id: 'cloud_item_1', name: 'สลัดอกไก่ (Cloud Past)', cal: 250, p: 30, c: 5, f: 5 }]
                },
                profile: { weight: 72, height: 175 }
            };
            window.applyCloudState(mockCloud);
            const pastItemExists = !!(state.logsByDate['2026-10-01'] && state.logsByDate['2026-10-01'].length > 0);
            return pastItemExists;
        })()`);
        console.log('Cloud past data retained via non-destructive merge:', mergeResult);
        if (!mergeResult) throw new Error('applyCloudState must retain past cloud logs');

        // Test 25: Unified Confirmation Modal (v5.8.2)
        console.log('--- Test 25: Unified Custom Confirm Modal ---');
        const modalExists = await evalJs('!!document.getElementById("globalConfirmModal")');
        if (!modalExists) throw new Error('Missing #globalConfirmModal DOM element');

        await evalJs(`(() => {
            window.__testModalConfirmed = false;
            showConfirmDialog({
                icon: '💊',
                title: 'ทดสอบการยืนยัน',
                message: 'คุณต้องการดำเนินการนี้หรือไม่?',
                confirmText: 'ยืนยันการลบ',
                onConfirm: () => { window.__testModalConfirmed = true; }
            });
        })()`);

        const isModalVisible = await evalJs('!document.getElementById("globalConfirmModal").classList.contains("hidden")');
        const modalTitle = await evalJs('document.getElementById("confirmModalTitle").textContent.trim()');
        const modalIcon = await evalJs('document.getElementById("confirmModalIcon").textContent.trim()');
        console.log('Confirm modal visible:', isModalVisible, '| Title:', modalTitle, '| Icon:', modalIcon);
        if (!isModalVisible || modalTitle !== 'ทดสอบการยืนยัน' || modalIcon !== '💊') {
            throw new Error('Confirm modal failed to render expected title, icon or visibility');
        }

        // Test confirming action
        await evalJs('closeConfirmDialog(true)');
        const wasCallbackFired = await evalJs('window.__testModalConfirmed === true');
        console.log('Confirm dialog callback executed:', wasCallbackFired);
        if (!wasCallbackFired) throw new Error('Confirm dialog onConfirm callback was not triggered');

                // Test 26: AI Smart Text & Voice Log Engine (v5.8.3)
        console.log('--- Test 26: AI Smart Text & Voice Log Engine ---');
        
        // 1. Verify UI buttons exist
        const voiceButtonsExist = await evalJs(`(() => {
            const mainBtn = !!document.getElementById('btnAiVoiceMain');
            const toolsBtn = !!document.getElementById('btnAiVoiceTools');
            const voiceTab = !!document.getElementById('tabBtnAiVoice');
            const photoTab = !!document.getElementById('tabBtnAiPhoto');
            const voicePane = !!document.getElementById('aiVoiceTabPane');
            return { mainBtn, toolsBtn, voiceTab, photoTab, voicePane };
        })()`);
        console.log('Voice buttons and elements exist:', voiceButtonsExist);
        if (!voiceButtonsExist.mainBtn || !voiceButtonsExist.voiceTab || !voiceButtonsExist.voicePane) {
            throw new Error('AI Voice UI elements are missing from DOM');
        }

        // 2. Open modal in voice tab
        await evalJs('openAiSnapModal("voice")');
        const modalTabState = await evalJs(`(() => {
            const modal = document.getElementById('aiSnapModal');
            const isOpen = !modal.classList.contains('hidden');
            const isVoiceVisible = !document.getElementById('aiVoiceTabPane').classList.contains('hidden');
            const isPhotoHidden = document.getElementById('aiPhotoTabPane').classList.contains('hidden');
            return { isOpen, isVoiceVisible, isPhotoHidden };
        })()`);
        console.log('AI Modal opened in voice tab:', modalTabState);
        if (!modalTabState.isOpen || !modalTabState.isVoiceVisible || !modalTabState.isPhotoHidden) {
            throw new Error('AI Modal failed to open directly in voice tab');
        }

        // 3. Tab switching test
        await evalJs('switchAiModalTab("photo")');
        const switchedToPhoto = await evalJs(`(() => {
            const isPhotoVisible = !document.getElementById('aiPhotoTabPane').classList.contains('hidden');
            const isVoiceHidden = document.getElementById('aiVoiceTabPane').classList.contains('hidden');
            return isPhotoVisible && isVoiceHidden;
        })()`);
        if (!switchedToPhoto) throw new Error('Tab switching to photo failed');

        await evalJs('switchAiModalTab("voice")');

        // 4. Test Sample Pill & Text Input
        await evalJs('setAiVoiceSample("ข้าวมันไก่ต้ม 1 จาน กับ โค้กซีโร่ 1 กระป๋อง")');
        const inputValue = await evalJs('document.getElementById("aiVoiceTextInput").value');
        console.log('Voice input set with sample pill:', inputValue);
        if (!inputValue.includes('ข้าวมันไก่ต้ม')) {
            throw new Error('setAiVoiceSample failed to set textarea value');
        }

        // 5. Run Voice / Text Analysis
        await evalJs('analyzeAiVoiceText()');
        let analysisDone = false;
        for (let i = 0; i < 20; i++) {
            await new Promise(r => setTimeout(r, 200));
            analysisDone = await evalJs(`(() => {
                const resSection = document.getElementById('aiVoiceResultState');
                return resSection && !resSection.classList.contains('hidden');
            })()`);
            if (analysisDone) break;
        }
        console.log('Voice analysis completed and result section shown:', analysisDone);
        if (!analysisDone) throw new Error('Voice analysis timed out or failed to render result section');

        // 6. Verify Multi-Item parsing results
        const voiceResultData = await evalJs(`(() => {
            const items = (window._currentAiVoiceResult || window._aiVoiceCurrentResult)?.items || [];
            const cards = document.querySelectorAll('#aiVoiceItemsListContainer > div').length;
            const totalCal = parseInt(document.getElementById('aiVoiceTotalCal').textContent) || 0;
            return { itemCount: items.length, cards, totalCal };
        })()`);
        console.log('Voice Multi-Item parsing verified:', voiceResultData);
        if (voiceResultData.itemCount < 2 || voiceResultData.cards < 2 || voiceResultData.totalCal <= 0) {
            throw new Error('Multi-item parser failed to detect at least 2 items or sum calories');
        }

        // 6b. Test per-item portion multiplier (2x -> back to 1x) & HTML escaping helper
        const portionAndEscapeTest = await evalJs(`(() => {
            const baseItemCal = Math.round(Number(window._currentAiVoiceResult.items[0].cal) || 0);
            const baseTotalCal = parseInt((document.getElementById('aiVoiceTotalCal').textContent || '0').replace(/,/g, ''), 10) || 0;
            window.setAiVoiceItemPortion(0, 2);
            const doubledItemCal = Math.round(Number(window._currentAiVoiceResult.items[0].cal) || 0);
            const doubledTotalCal = parseInt((document.getElementById('aiVoiceTotalCal').textContent || '0').replace(/,/g, ''), 10) || 0;
            const portionSet = window._currentAiVoiceResult.items[0]._portion === 2;
            window.setAiVoiceItemPortion(0, 1);
            const restoredItemCal = Math.round(Number(window._currentAiVoiceResult.items[0].cal) || 0);
            const escaped = window.escapeAiHtml('<img onerror=1>');
            return {
                baseItemCal,
                doubledItemCal,
                doubledTotalCal,
                baseTotalCal,
                portionSet,
                restoredItemCal,
                escapeOk: !escaped.includes('<') && !escaped.includes('>') && escaped.includes('&lt;') && escaped.includes('&gt;')
            };
        })()`);
        console.log('Voice portion multiplier & XSS escape verified:', portionAndEscapeTest);
        if (!portionAndEscapeTest.portionSet ||
            portionAndEscapeTest.doubledItemCal !== portionAndEscapeTest.baseItemCal * 2 ||
            portionAndEscapeTest.restoredItemCal !== portionAndEscapeTest.baseItemCal ||
            !portionAndEscapeTest.escapeOk) {
            throw new Error('Voice portion multiplier or escapeAiHtml check failed: ' + JSON.stringify(portionAndEscapeTest));
        }

        // 7. Delete an item from result list
        const initialVoiceCount = voiceResultData.itemCount;
        await evalJs('removeAiVoiceResultItem(1)');
        const voiceAfterDeleteCount = await evalJs('(window._currentAiVoiceResult || window._aiVoiceCurrentResult)?.items?.length || 0');
        console.log('After item deletion count:', voiceAfterDeleteCount, 'from initial:', initialVoiceCount);
        if (voiceAfterDeleteCount !== initialVoiceCount - 1) {
            throw new Error('removeAiVoiceResultItem failed to reduce items count');
        }

        // 8. Save meals to diary
        const initialDateLogsCount = await evalJs('state.logsByDate[state.selectedDate]?.length || 0');
        await evalJs('saveAiVoiceAnalyzedMeals()');
        await new Promise(r => setTimeout(r, 450));
        const afterSaveDateLogsCount = await evalJs('state.logsByDate[state.selectedDate]?.length || 0');
        const isModalClosed = await evalJs('document.getElementById("aiSnapModal").classList.contains("hidden") || !document.getElementById("aiSnapModal").classList.contains("modal-open")');
        console.log('Meals saved from voice log:', { initialDateLogsCount, afterSaveDateLogsCount, isModalClosed });
        if (afterSaveDateLogsCount <= initialDateLogsCount || !isModalClosed) {
            throw new Error('saveAiVoiceAnalyzedMeals failed to log meals to state or close modal');
        }

        // 9. Re-open voice mode and verify previous state & input are cleanly reset + recent queries shown
        await evalJs('openAiSnapModal("voice")');
        const reopenResetState = await evalJs(`(() => ({
            textVal: document.getElementById('aiVoiceTextInput')?.value,
            inputVisible: !document.getElementById('aiVoiceInputState')?.classList.contains('hidden'),
            resultHidden: document.getElementById('aiVoiceResultState')?.classList.contains('hidden'),
            resultVarsCleared: window._currentAiVoiceResult === null && window._aiVoiceCurrentResult === null,
            recentsVisible: !document.getElementById('aiVoiceRecentQueriesSection')?.classList.contains('hidden'),
            recentsCount: document.querySelectorAll('#aiVoiceRecentQueriesList button').length
        }))()`);
        console.log('Voice mode reset on reopen verified:', reopenResetState);
        if (reopenResetState.textVal !== '' || !reopenResetState.inputVisible || !reopenResetState.resultHidden || !reopenResetState.resultVarsCleared || !reopenResetState.recentsVisible || reopenResetState.recentsCount < 1) {
            throw new Error('Voice mode did not cleanly reset or show recent queries on reopen: ' + JSON.stringify(reopenResetState));
        }
        await evalJs('closeAiSnapModal()');
        await new Promise(r => setTimeout(r, 350));

        // Test 27: Ghost Duplicate Meal Logs Automatic Cleanup (e.g. 2261 -> 4311 kcal bug fix)
        console.log('--- Test 27: Ghost Duplicate Meal Logs Automatic Cleanup ---');
        const dedupResult = await evalJs(`(() => {
            const today = state.selectedDate;
            // Inject simulated ghost duplicates from sync
            const testList = [
                { id: 'item_1', name: 'ข้าวกะเพราหมูสับ', meal: 'lunch', cal: 620, p: 26, c: 65, f: 28, portion: 1 },
                { id: 'item_2', name: 'ข้าวกะเพราหมูสับ', meal: 'lunch', cal: 620, p: 26, c: 65, f: 28, portion: 1 }, // duplicate!
                { id: 'item_3', name: 'ไข่ต้ม', meal: 'breakfast', cal: 75, p: 6, c: 1, f: 5, portion: 1 },
                { id: 'item_4', name: 'ไข่ต้ม', meal: 'breakfast', cal: 75, p: 6, c: 1, f: 5, portion: 1 } // duplicate!
            ];
            const cleaned = window.cleanDuplicateMealLogs(testList);
            const initialCal = testList.reduce((s, m) => s + m.cal, 0);
            const cleanedCal = cleaned.reduce((s, m) => s + m.cal, 0);
            return {
                initialCount: testList.length,
                cleanedCount: cleaned.length,
                initialCal,
                cleanedCal
            };
        })()`);
        console.log('Ghost duplicate cleanup results:', dedupResult);
        if (dedupResult.initialCount !== 4 || dedupResult.cleanedCount !== 2 || dedupResult.cleanedCal !== 695) {
            throw new Error(`cleanDuplicateMealLogs failed! Expected 2 items / 695 kcal, got ${dedupResult.cleanedCount} items / ${dedupResult.cleanedCal} kcal`);
        }

        // Test 28: AI Smart Text Input, Sample Pill Setter & Clear Cycle
        console.log('--- Test 28: AI Smart Text Input & Clear Cycle ---');
        const textClearTest = await evalJs(`(() => {
            // 1. Set text into textarea
            const input = document.getElementById('aiVoiceTextInput');
            input.value = 'ข้าวหมูแดง 1 จาน';

            // 2. Call clearAiVoiceText — should clear text
            window.clearAiVoiceText();
            const valAfterClear = input.value;

            // 3. Test sample setter
            window.setAiVoiceSample('ข้าวมันไก่พิเศษ 1 จาน');
            const valAfterSample = input.value;

            // 4. Safe stubs check
            let safeStubsOk = true;
            try {
                window.startAiVoiceRecording();
                window.stopAiVoiceRecording();
                window.toggleAiVoiceRecording();
            } catch(e) {
                safeStubsOk = false;
            }

            return {
                valAfterClear,
                valAfterSample,
                safeStubsOk
            };
        })()`);
        console.log('AI Smart Text clear and sample test:', textClearTest);
        if (textClearTest.valAfterClear !== '' || textClearTest.valAfterSample !== 'ข้าวมันไก่พิเศษ 1 จาน' || !textClearTest.safeStubsOk) {
            throw new Error('AI Smart Text clear or sample test failed');
        }

        // Test 29: Living App Companion Empathy Nudge System
        console.log('--- Test 29: Living App Companion Empathy Nudge System ---');
        const companionTest = await evalJs(`(() => {
            const bubble = document.getElementById('livingCompanionBubble');
            if (!bubble) return { hasBubble: false };

            // Trigger sample nudge
            window.showLivingCompanionNudge({
                id: 'test_nudge',
                icon: '🥑',
                category: 'ทดสอบแอพมีชีวิต',
                message: 'สวัสดีจ้า ทดสอบเพื่อนคู่คิดทำงานสมบูรณ์แบบ',
                actionText: 'รับทราบ',
                actionFn: () => {}
            });

            const isShown = !bubble.classList.contains('hidden');
            const msg = document.getElementById('companionNudgeMessage')?.textContent || '';
            const icon = document.getElementById('companionMascotIcon')?.textContent || '';
            const hasAction = document.querySelectorAll('#companionActionArea button').length >= 2;

            // Dismiss
            window.dismissLivingCompanionNudge();

            return {
                hasBubble: true,
                isShown,
                msgMatches: msg.includes('สวัสดีจ้า'),
                iconMatches: icon === '🥑',
                hasAction
            };
        })()`);
        console.log('Living App Companion test:', companionTest);
        if (!companionTest.hasBubble || !companionTest.isShown || !companionTest.msgMatches || !companionTest.iconMatches || !companionTest.hasAction) {
            throw new Error('Living App Companion test failed');
        }

        // Test 30: Smart Cloud & Local Food Cache Engine (v5.8.5)
        console.log('--- Test 30: Smart Cloud & Local Food Cache Engine ---');
        const cacheTestResult = await evalJs(`(() => {
            // 1. Verify Normalizer
            const raw = '  ข้าวมันไก่ไม่หนัง 1 จาน ครับ! ';
            const norm = window.normalizeFoodCacheKey(raw);
            const normMatches = norm === 'ข้าวมันไก่ไม่หนัง 1 จาน';

            // 2. Verify UI elements exist
            const cacheBadge = document.getElementById('aiVoiceCacheBadge');
            const recomputeRow = document.getElementById('aiVoiceCacheRecomputeRow');
            const hasElements = !!cacheBadge && !!recomputeRow;

            // 3. Save item to smart cache
            window.saveAiFoodSmartCache('ข้าวมันไก่พิเศษ 1 จาน', {
                summaryTitle: 'ข้าวมันไก่พิเศษ',
                suggestedMeal: 'lunch',
                totalCal: 550,
                totalP: 32,
                totalC: 60,
                totalF: 15,
                items: [{ foodName: 'ข้าวมันไก่', servingSize: '1 จาน', cal: 550, p: 32, c: 60, f: 15 }],
                healthyTip: 'พลังงานครบถ้วน'
            });

            // 4. Query from cache
            let localHitOk = false;
            try {
                const rawCache = localStorage.getItem('novafit_ai_food_cache');
                const parsed = JSON.parse(rawCache || '{}');
                const matchedKey = window.generateFoodCacheDocId ? window.generateFoodCacheDocId('ข้าวมันไก่พิเศษ 1 จาน') : 'ข้าวมันไก่พิเศษ 1 จาน';
                localHitOk = !!parsed[matchedKey];
            } catch(e) {}

            return {
                normMatches,
                hasElements,
                localHitOk,
                hasReAnalyzeFn: typeof window.reAnalyzeAiVoiceWithGemini === 'function'
            };
        })()`);
        console.log('Smart Cache Test Result:', cacheTestResult);
        if (!cacheTestResult.normMatches || !cacheTestResult.hasElements || !cacheTestResult.localHitOk || !cacheTestResult.hasReAnalyzeFn) {
            throw new Error('Smart Cache Engine verification failed: ' + JSON.stringify(cacheTestResult));
        }

        // Test 31: Admin Table Pagination Engine

        console.log('--- Test 31: Admin Table Pagination Engine ---');
        await sendCdp('Page.navigate', { url: 'http://localhost:8195/admin.html' });
        
        let isReady = false;
        for (let i = 0; i < 25; i++) {
            await new Promise(r => setTimeout(r, 200));
            try {
                isReady = await evalJs('typeof window.renderPaginationControls === "function" && !!document.getElementById("usersPagination")');
                if (isReady) break;
            } catch (e) {}
        }
        console.log('Admin page loaded and pagination engine ready:', isReady);

        const usersPagExists = await evalJs('!!document.getElementById("usersPagination")');
        const aiLogsPagExists = await evalJs('!!document.getElementById("aiScanLogsPagination")');
        const msgLogsPagExists = await evalJs('!!document.getElementById("messageLogsPagination")');
        const customPresetsPagExists = await evalJs('!!document.getElementById("customPresetsPagination")');

        console.log('Admin pagination containers exist:', { usersPagExists, aiLogsPagExists, msgLogsPagExists, customPresetsPagExists });
        if (!usersPagExists || !aiLogsPagExists || !msgLogsPagExists || !customPresetsPagExists) {
            throw new Error('Missing admin pagination container elements');
        }

        const paginationRenderTest = await evalJs(`(() => {
            window.renderPaginationControls({
                containerId: 'usersPagination',
                totalItems: 45,
                currentPage: 2,
                pageSize: 10,
                onPageChange: 'changeUsersPage',
                onPageSizeChange: 'changeUsersPageSize'
            });
            const text = document.getElementById('usersPagination').textContent;
            return text.includes('11') && text.includes('20') && text.includes('45');
        })()`);
        console.log('Pagination control rendered correct slice text:', paginationRenderTest);
        if (!paginationRenderTest) throw new Error('Pagination control failed to render expected item range text');

        // Test 32: Admin AI Scan Logs Table Data Mapping Test
        console.log('--- Test 32: Admin AI Scan Logs Table Data Mapping ---');
        const aiScanTableTest = await evalJs(`(() => {
            window._currentAiScanLogs = [
                {
                    id: 'test_doc_1',
                    timestamp: 1729400000000,
                    userPhoto: 'icon.svg',
                    userName: 'สมชาย รักสุขภาพ',
                    userEmail: 'somchai@gmail.com',
                    foodName: 'ข้าวกะเพราไก่ไข่ดาว',
                    cal: 550,
                    p: 35,
                    c: 50,
                    f: 18,
                    environment: 'uat'
                }
            ];
            window._aiLogsCurrentPage = 1;
            window._aiLogsPageSize = 10;
            window.renderAiScanLogsSlice();
            const rowHtml = document.getElementById('adminAiScanLogsTableBody').innerHTML;
            const hasFood = rowHtml.includes('ข้าวกะเพราไก่ไข่ดาว');
            const hasUser = rowHtml.includes('สมชาย รักสุขภาพ');
            const hasCal = rowHtml.includes('550 kcal');
            const hasMacros = rowHtml.includes('P:35g C:50g F:18g');
            const hasUat = rowHtml.includes('UAT');
            return { hasFood, hasUser, hasCal, hasMacros, hasUat };
        })()`);
        console.log('AI Scan table rendered properly with real data:', aiScanTableTest);
        if (!aiScanTableTest.hasFood || !aiScanTableTest.hasUser || !aiScanTableTest.hasCal || !aiScanTableTest.hasMacros || !aiScanTableTest.hasUat) {
            throw new Error('AI scan logs table rendering failed to display mapped data!');
        }

        // Verify Admin Token Savings elements exist on admin.html
        const adminCacheStatsTest = await evalJs(`(() => {
            const hasTokensSavedCard = !!document.getElementById('statAiTokensSaved');
            const hasUniqueFoods = !!document.getElementById('statCachedUniqueFoods');
            const hasTopDishes = !!document.getElementById('topCachedDishesList');
            return { hasTokensSavedCard, hasUniqueFoods, hasTopDishes };
        })()`);
        console.log('Admin Token Savings elements exist on admin.html:', adminCacheStatsTest);
        if (!adminCacheStatsTest.hasTokensSavedCard || !adminCacheStatsTest.hasUniqueFoods || !adminCacheStatsTest.hasTopDishes) {
            throw new Error('Admin Token Savings elements missing from DOM!');
        }

        // Test 33: Visual Photo Recents & Universal Search Cache Integration (v5.8.6)
        console.log('--- Test 33: Visual Photo Recents & Universal Search Cache Integration ---');
        await sendCdp('Page.navigate', { url: 'http://localhost:8195/' });
        let isMainReady = false;
        for (let i = 0; i < 25; i++) {
            await new Promise(r => setTimeout(r, 200));
            try {
                isMainReady = await evalJs('typeof window.saveToRecentPhotos === "function" && typeof window.onSearchFood === "function"');
                if (isMainReady) break;
            } catch (e) {}
        }
        console.log('Main app page reloaded and ready:', isMainReady);
        
        // 1. Verify Visual Photo Recents saving and rendering
        const recentsTest = await evalJs(`(() => {
            saveToRecentPhotos({
                foodName: 'สเต็กอกไก่พริกไทยดำ (Test Photo)',
                cal: 290,
                p: 45,
                c: 5,
                f: 8,
                servingSize: '1 จาน'
            });
            renderAiSnapRecentDishes();
            const sectionVisible = !document.getElementById('aiSnapRecentDishesSection').classList.contains('hidden');
            const listHtml = document.getElementById('aiSnapRecentDishesList').innerHTML;
            const hasDish = listHtml.includes('สเต็กอกไก่พริกไทยดำ');
            const hasCal = listHtml.includes('290 kcal');
            return { sectionVisible, hasDish, hasCal };
        })()`);
        console.log('Visual Photo Recents rendering verified:', recentsTest);
        if (!recentsTest.sectionVisible || !recentsTest.hasDish || !recentsTest.hasCal) {
            throw new Error('Visual photo recents failed to render saved dishes!');
        }

        // 2. Verify Universal Search retrieves from Cache
        const cacheSearchTest = await evalJs(`(() => {
            const sampleCache = {
                'salmon-salad-test': {
                    items: [
                        { foodName: 'สลัดแซลมอนย่างเทอริยากิ (Cache)', p: 30, c: 15, f: 12, cal: 310, servingSize: '1 จาน' }
                    ]
                }
            };
            localStorage.setItem('novafit_ai_food_cache', JSON.stringify(sampleCache));
            onSearchFood('แซลมอนย่าง');
            const searchHtml = document.getElementById('quickFoodList').innerHTML;
            const hasCachedFood = searchHtml.includes('สลัดแซลมอนย่างเทอริยากิ');
            const hasCacheBadge = searchHtml.includes('⚡ AI') || searchHtml.includes('⚡ คลังจำ AI');
            clearFoodSearch();
            return { hasCachedFood, hasCacheBadge };
        })()`);
        console.log('Universal Search with Cache verified:', cacheSearchTest);
        if (!cacheSearchTest.hasCachedFood || !cacheSearchTest.hasCacheBadge) {
            throw new Error('Universal search failed to retrieve and display cached meal!');
        }

        // Test 34: Guest Activity Tracking & Admin User Segment Filtering (Phase 1 - v5.9.4)
        console.log('--- Test 34: Guest Activity Tracking & Admin User Segment Filtering (Phase 1) ---');
        const guestTrackingTest = await evalJs(`(() => {
            const hasGuestFn = typeof window.syncGuestSession === 'function';
            const hasFrame = window.state && window.state.prestigeFrame === 'novice';
            const hasStreak = window.state && typeof window.state.streakDays === 'number';
            return { hasGuestFn, hasFrame, hasStreak };
        })()`);
        console.log('Guest session & Prestige Frame foundation verified:', guestTrackingTest);
        if (!guestTrackingTest.hasGuestFn || !guestTrackingTest.hasFrame || !guestTrackingTest.hasStreak) {
            throw new Error('Guest tracking function or prestige frame state schema missing!');
        }

        // Test Admin User Type Filtering
        await sendCdp('Page.navigate', { url: 'http://localhost:8195/admin.html' });
        let isAdminReady = false;
        for (let i = 0; i < 25; i++) {
            await new Promise(r => setTimeout(r, 200));
            try {
                isAdminReady = await evalJs('typeof window.setUserTypeFilter === "function" && typeof window.renderAdminOverview === "function" && !!document.getElementById("btnFilterUserGuest")');
                if (isAdminReady) break;
            } catch (e) {}
        }
        console.log('Admin page loaded for guest filter test:', isAdminReady);
        const adminGuestFilterTest = await evalJs(`(() => {
            const btnAll = document.getElementById('btnFilterUserAll');
            const btnGoogle = document.getElementById('btnFilterUserGoogle');
            const btnGuest = document.getElementById('btnFilterUserGuest');
            const hasFilterFn = typeof window.setUserTypeFilter === 'function';

            // Simulate mixed user dataset
            window.allUsersData = [
                { uid: 'u_goog_1', isGuest: false, displayName: 'สมชาย รักดี', email: 'somchai@gmail.com', updatedAt: new Date().toISOString() },
                { uid: 'guest_dev_1', isGuest: true, displayName: 'ผู้ใช้ทั่วไป (iOS)', platform: 'iOS', updatedAt: new Date().toISOString() }
            ];
            window.renderAdminOverview();
            
            // Check counts
            const totalText = document.getElementById('countFilterAll').textContent;
            const googleText = document.getElementById('countFilterGoogle').textContent;
            const guestText = document.getElementById('countFilterGuest').textContent;

            // Trigger filter guest
            window.setUserTypeFilter('guest');
            const tbodyHtml = document.getElementById('usersTableBody').innerHTML;
            const hasGuestRow = tbodyHtml.includes('ผู้ใช้ทั่วไป (iOS)') && tbodyHtml.includes('⚪ Guest');
            const noGoogleRow = !tbodyHtml.includes('somchai@gmail.com');

            return {
                buttonsExist: !!(btnAll && btnGoogle && btnGuest && hasFilterFn),
                totalText,
                googleText,
                guestText,
                hasGuestRow,
                noGoogleRow
            };
        })()`);
        console.log('Admin Guest & Google Filter verified:', adminGuestFilterTest);
        if (!adminGuestFilterTest.buttonsExist || !adminGuestFilterTest.hasGuestRow || !adminGuestFilterTest.noGoogleRow) {
            throw new Error('Admin guest user filtering failed!');
        }

        console.log('--- Test 35: Prestige Avatar Frames, Verified Streak & Anti-Cheat Engine (Phase 2 & 3) ---');
        // Part A: Test Admin Security Logs Tab (we are already on admin.html)
        const adminSecurityTest = await evalJs(`(() => {
            const hasTabBtn = !!document.getElementById('tabBtn_security_logs');
            const hasTabView = !!document.getElementById('tabView_security_logs');
            const hasTotalCounter = !!document.getElementById('countSecurityTotal');
            const hasFrameCounter = !!document.getElementById('countSecurityFrameTamper');
            const hasStreakCounter = !!document.getElementById('countSecurityStreakTamper');

            // Switch to security_logs tab
            window.switchAdminTab('security_logs');
            const isTabActive = !document.getElementById('tabView_security_logs').classList.contains('hidden');

            // Mock security logs data
            window.allSecurityLogsData = [
                {
                    id: 'sec_test_1',
                    type: 'UNAUTHORIZED_PRESTIGE_EQUIP',
                    reason: 'User attempted to equip locked frame diamond without required streak (100 days)',
                    timestamp: new Date().toISOString(),
                    platform: 'iOS',
                    deviceId: 'dev_iphone_tamper_1',
                    userEmail: 'guest',
                    details: { attemptedFrame: 'diamond', reqDays: 100, verifiedStreak: 2 }
                },
                {
                    id: 'sec_test_2',
                    type: 'STREAK_SPOOF_TAMPER',
                    reason: 'Claimed streak (999 days) exceeds verified consecutive meal days (1 days)',
                    timestamp: new Date().toISOString(),
                    platform: 'Desktop',
                    deviceId: 'dev_mac_hacker_2',
                    userEmail: 'hacker@example.com',
                    details: { claimed: 999, verified: 1 }
                }
            ];
            window.loadAdminSecurityLogs();

            const totalText = document.getElementById('countSecurityTotal').textContent;
            const frameText = document.getElementById('countSecurityFrameTamper').textContent;
            const streakText = document.getElementById('countSecurityStreakTamper').textContent;
            const tbodyHtml = document.getElementById('securityLogsTableBody').innerHTML;

            const hasUnauthorizedRow = tbodyHtml.includes('พยายามสวมกรอบผิดกฎ') && tbodyHtml.includes('diamond');
            const hasStreakRow = tbodyHtml.includes('ปลอมแปลงสตรีค') && tbodyHtml.includes('hacker@example.com');
            const hasDefenseBadge = tbodyHtml.includes('สกัดกั้น &amp; รีเซ็ตสำเร็จ') || tbodyHtml.includes('สกัดกั้น & รีเซ็ตสำเร็จ');

            return {
                elementsExist: hasTabBtn && hasTabView && hasTotalCounter && hasFrameCounter && hasStreakCounter,
                isTabActive,
                totalText,
                frameText,
                streakText,
                hasUnauthorizedRow,
                hasStreakRow,
                hasDefenseBadge
            };
        })()`);
        console.log('Admin Security Audit Tab verified:', adminSecurityTest);
        if (!adminSecurityTest.elementsExist || !adminSecurityTest.isTabActive || !adminSecurityTest.hasUnauthorizedRow || !adminSecurityTest.hasStreakRow) {
            throw new Error('Admin Security Audit verification failed!');
        }

        // Part B: Navigate back to Main App and test Streak Math & Anti-Cheat Guards
        await sendCdp('Page.navigate', { url: 'http://localhost:8195/' });
        let isMainAppReady = false;
        for (let i = 0; i < 25; i++) {
            await new Promise(r => setTimeout(r, 200));
            try {
                isMainAppReady = await evalJs('typeof window.calculateVerifiedStreak === "function" && typeof window.getTodayStr === "function" && typeof window.equipPrestigeFrame === "function" && !!document.getElementById("btnGuestWardrobe")');
                if (isMainAppReady) break;
            } catch (e) {}
        }
        console.log('Main app ready for Prestige Frame test:', isMainAppReady);

        const prestigeEngineTest = await evalJs(`(() => {
            const toLocalStr = (d) => {
                const year = d.getFullYear();
                const month = String(d.getMonth() + 1).padStart(2, '0');
                const day = String(d.getDate()).padStart(2, '0');
                return \`\${year}-\${month}-\${day}\`;
            };
            const todayStr = typeof window.getTodayStr === 'function' ? window.getTodayStr() : new Date().toISOString().split('T')[0];
            const dObj = new Date(todayStr + 'T00:00:00');
            dObj.setDate(dObj.getDate() - 1);
            const yestStr = toLocalStr(dObj);
            dObj.setDate(dObj.getDate() - 1);
            const day2Str = toLocalStr(dObj);

            // 1. Test mathematical streak calculation
            const emptyLogs = {};
            const streakZero = window.calculateVerifiedStreak(emptyLogs, todayStr);

            const oneDayLogs = { [todayStr]: [{ name: 'อกไก่ต้ม', cal: 150 }] };
            const streakOne = window.calculateVerifiedStreak(oneDayLogs, todayStr);

            const twoDayLogs = {
                [yestStr]: [{ name: 'ไข่ต้ม', cal: 75 }],
                [todayStr]: [{ name: 'อกไก่ต้ม', cal: 150 }]
            };
            const streakTwo = window.calculateVerifiedStreak(twoDayLogs, todayStr);

            const threeDayLogs = {
                [day2Str]: [{ name: 'สลัด', cal: 120 }],
                [yestStr]: [{ name: 'ไข่ต้ม', cal: 75 }],
                [todayStr]: [{ name: 'อกไก่ต้ม', cal: 150 }]
            };
            const streakThree = window.calculateVerifiedStreak(threeDayLogs, todayStr);

            // 1.1 Test 7 Consecutive Days Streak (Fixes Timezone Offset Bug)
            const sevenDayLogs = {};
            const curDate = new Date(todayStr + 'T00:00:00');
            for (let i = 0; i < 7; i++) {
                const s = toLocalStr(curDate);
                sevenDayLogs[s] = [{ name: 'อาหารมื้อ ' + (i + 1), cal: 200 }];
                curDate.setDate(curDate.getDate() - 1);
            }
            const streakSeven = window.calculateVerifiedStreak(sevenDayLogs, todayStr);
            const isSilverUnlocked = window.isFrameUnlocked('silver', streakSeven, false);

            // 2. Test Anti-Cheat: Spoof tampering rejection
            window.state.streakDays = 999;
            window.state.logsByDate = oneDayLogs;
            window.verifyAndSanitizeStreak();
            const sanitizedStreak = window.state.streakDays; // Must be clamped to 1!

            // 3. Test Unauthorized Frame Equip Rejection
            window.state.prestigeFrame = 'novice';
            window.state.isVip = false;
            window.equipPrestigeFrame('diamond'); // Requires 100 days
            const frameAfterIllegalEquip = window.state.prestigeFrame; // Must NOT be diamond!

            // 4. Test Legitimate Frame Unlock & Equip
            window.state.logsByDate = threeDayLogs;
            window.verifyAndSanitizeStreak();
            window.equipPrestigeFrame('bronze'); // Requires 3 days
            const frameAfterLegalEquip = window.state.prestigeFrame; // Must be bronze!

            // 5. Test Wardrobe Modal opening & rendering
            window.openPrestigeWardrobeModal();
            const wardrobeModal = document.getElementById('prestigeWardrobeModal');
            const wardrobeList = document.getElementById('wardrobeTiersList');
            const isWardrobeOpen = !wardrobeModal.classList.contains('hidden');
            const wardrobeHasBronze = wardrobeList.innerHTML.includes('Bronze Sprout') && wardrobeList.innerHTML.includes('ใช้งานอยู่');
            window.closePrestigeWardrobeModal();

            return {
                streakZero,
                streakOne,
                streakTwo,
                streakThree,
                streakSeven,
                isSilverUnlocked,
                sanitizedStreak,
                frameAfterIllegalEquip,
                frameAfterLegalEquip,
                isWardrobeOpen,
                wardrobeHasBronze
            };
        })()`);
        console.log('Prestige Engine & Anti-Cheat verified:', prestigeEngineTest);

        if (prestigeEngineTest.streakZero !== 0 ||
            prestigeEngineTest.streakOne !== 1 ||
            prestigeEngineTest.streakTwo !== 2 ||
            prestigeEngineTest.streakThree !== 3 ||
            prestigeEngineTest.streakSeven !== 7 ||
            !prestigeEngineTest.isSilverUnlocked ||
            prestigeEngineTest.sanitizedStreak !== 1 ||
            prestigeEngineTest.frameAfterIllegalEquip === 'diamond' ||
            prestigeEngineTest.frameAfterLegalEquip !== 'bronze' ||
            !prestigeEngineTest.isWardrobeOpen ||
            !prestigeEngineTest.wardrobeHasBronze) {
            throw new Error('Prestige Avatar Frame & Anti-Cheat Engine test failed!');
        }

        // Test 36: Mobile Header Title Clearance, Custom Profile Picture & Name Edit, and Real PNG Prestige Frames with Dynamic Animations (v5.9.6)
        console.log('--- Test 36: Profile Edit, Mobile Header Clearance & PNG Frame Animations ---');
        const v596Test = await evalJs(`(() => {
            // 1. Mobile Header title clearance
            const userNameEl = document.getElementById('userName');
            const hasMobileHiddenClass = userNameEl && userNameEl.classList.contains('hidden') && userNameEl.classList.contains('sm:inline');

            // 2. Custom Display Name edit
            const inputName = document.getElementById('wardrobeDisplayNameInput');
            if (inputName) inputName.value = 'โค้ชเบนซ์ Nova';
            window.saveProfileDisplayName();
            const savedDisplayName = window.state.userDisplayName;
            const headerDisplayName = userNameEl ? userNameEl.textContent : '';

            // 3. Custom Avatar Photo
            const sampleAvatar = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
            window.state.userAvatarUrl = sampleAvatar;
            window.saveState();
            window.renderPrestigeFrames();
            window.renderWardrobeModal();

            const guestImg = document.getElementById('guestAvatarImg');
            const guestDef = document.getElementById('guestAvatarDefault');
            const guestImgVisible = guestImg && !guestImg.classList.contains('hidden');
            const guestDefHidden = guestDef && guestDef.classList.contains('hidden');

            // Remove photo test
            window.removeCustomAvatarPhoto();
            const photoRemoved = window.state.userAvatarUrl === '';
            const guestDefRestored = guestDef && !guestDef.classList.contains('hidden');

            // 4. Real PNG Frame Overlays with dynamic animation effects
            const noviceFrame = window.PRESTIGE_TIERS.novice.frameImg;
            const noviceEffect = window.PRESTIGE_TIERS.novice.effectClass;
            const bronzeFrame = window.PRESTIGE_TIERS.bronze.frameImg;
            const bronzeEffect = window.PRESTIGE_TIERS.bronze.effectClass;
            const goldFrame = window.PRESTIGE_TIERS.gold.frameImg;
            const goldEffect = window.PRESTIGE_TIERS.gold.effectClass;

            window.equipPrestigeFrame('novice');
            const guestFrameEl = document.getElementById('guestAvatarFrame');
            const guestFrameSrcNovice = guestFrameEl ? guestFrameEl.src : '';
            const guestFrameClassNovice = guestFrameEl ? guestFrameEl.className : '';

            window.equipPrestigeFrame('bronze');
            const guestFrameSrcBronze = guestFrameEl ? guestFrameEl.src : '';
            const guestFrameClassBronze = guestFrameEl ? guestFrameEl.className : '';

            const wardrobeList = document.getElementById('wardrobeTiersList');
            const hasPngImagesInList = wardrobeList && wardrobeList.innerHTML.includes('frames/frame-novice.png') && wardrobeList.innerHTML.includes('frames/frame-bronze.png');
            const hasEffectsInList = wardrobeList && wardrobeList.innerHTML.includes('effect-novice') && wardrobeList.innerHTML.includes('effect-bronze');

            return {
                hasMobileHiddenClass,
                savedDisplayName,
                headerDisplayName,
                guestImgVisible,
                guestDefHidden,
                photoRemoved,
                guestDefRestored,
                noviceFrame,
                noviceEffect,
                bronzeFrame,
                bronzeEffect,
                goldFrame,
                goldEffect,
                guestFrameSrcNovice,
                guestFrameClassNovice,
                guestFrameSrcBronze,
                guestFrameClassBronze,
                hasPngImagesInList,
                hasEffectsInList
            };
        })()`);
        console.log('v5.9.6 Features verified:', v596Test);

        if (!v596Test.hasMobileHiddenClass ||
            v596Test.savedDisplayName !== 'โค้ชเบนซ์ Nova' ||
            v596Test.headerDisplayName !== 'โค้ชเบนซ์ Nova' ||
            !v596Test.guestImgVisible ||
            !v596Test.guestDefHidden ||
            !v596Test.photoRemoved ||
            !v596Test.guestDefRestored ||
            v596Test.noviceFrame !== 'frames/frame-novice.png' ||
            v596Test.noviceEffect !== 'effect-novice' ||
            v596Test.bronzeFrame !== 'frames/frame-bronze.png' ||
            v596Test.bronzeEffect !== 'effect-bronze' ||
            !v596Test.guestFrameSrcNovice.includes('frames/frame-novice.png') ||
            !v596Test.guestFrameClassNovice.includes('effect-novice') ||
            !v596Test.guestFrameSrcBronze.includes('frames/frame-bronze.png') ||
            !v596Test.guestFrameClassBronze.includes('effect-bronze') ||
            !v596Test.hasPngImagesInList ||
            !v596Test.hasEffectsInList) {
            throw new Error('Test 36: Mobile Header, Profile Edit and PNG Frames integration failed: ' + JSON.stringify(v596Test));
        }

        // Test 37: Nova Chef App Preloader, Action Micro-Loader & Modal-Floating High-Z Toast System (v5.9.7)
        console.log('--- Test 37: Nova Chef Preloader, Mini Loader & High-Z Toast ---');
        const v597Test = await evalJs(`(() => {
            // 1. Toast Container Elevated Stacking
            const toastContainer = document.getElementById('toastContainer');
            const hasHighZ = toastContainer && toastContainer.className.includes('z-[100000]');
            const isCenteredMobile = toastContainer && toastContainer.className.includes('left-1/2');

            // 2. Toast Generation
            window.showToast('✨ ทดสอบ Toast v5.9.7');
            const hasToastEl = toastContainer && toastContainer.children.length > 0;

            // 3. App Preloader & Dismissal
            const preloader = document.getElementById('novaAppPreloader');
            const hasPreloader = !!preloader;
            const preloaderZ = preloader && preloader.className.includes('z-[99999]');
            const phraseEl = document.getElementById('preloaderPhrase');
            const hasPhrase = !!phraseEl;
            window.dismissAppPreloader();

            // 4. Action Micro-Loader
            const miniLoader = document.getElementById('novaMiniLoader');
            const hasMiniLoader = !!miniLoader;
            window.showMiniLoader('🔄 กำลังทดสอบระบบซิงค์...');
            const miniLoaderVisible = miniLoader && !miniLoader.classList.contains('hidden');
            const miniText = document.getElementById('miniLoaderText')?.textContent;
            window.hideMiniLoader();

            // 5. Version Alignment
            const appVersion = window.APP_VERSION;
            const toolsBadge = document.getElementById('toolsVersionBadge')?.textContent;

            return {
                hasHighZ,
                isCenteredMobile,
                hasToastEl,
                hasPreloader,
                preloaderZ,
                hasPhrase,
                hasMiniLoader,
                miniLoaderVisible,
                miniText,
                appVersion,
                toolsBadge
            };
        })()`);
        console.log('v5.9.7 Features verified:', v597Test);

        if (!v597Test.hasHighZ ||
            !v597Test.isCenteredMobile ||
            !v597Test.hasToastEl ||
            !v597Test.hasPreloader ||
            !v597Test.preloaderZ ||
            !v597Test.hasPhrase ||
            !v597Test.hasMiniLoader ||
            !v597Test.miniLoaderVisible ||
            v597Test.miniText !== '🔄 กำลังทดสอบระบบซิงค์...') {
            throw new Error('Test 37: Preloader, Mini Loader and High-Z Toast failed: ' + JSON.stringify(v597Test));
        }

        // Test 38: Avocado Cat Mascot Logo, Mobile/Desktop Favicons & PWA Manifest Icons (v5.9.8)
        console.log('--- Test 38: Avocado Cat Mascot Logo, Favicons & PWA Icons ---');
        const v598Test = await evalJs(`(() => {
            // 1. Header brand logo
            const headerLogoImg = document.querySelector('header img[src="icon-192.png"]');
            const hasHeaderLogo = !!headerLogoImg;

            // 2. Favicons in document head
            const appleIcon = document.querySelector('link[rel="apple-touch-icon"][href="apple-touch-icon.png"]');
            const fav32 = document.querySelector('link[rel="icon"][sizes="32x32"][href="favicon-32x32.png"]');
            const fav16 = document.querySelector('link[rel="icon"][sizes="16x16"][href="favicon-16x16.png"]');
            const favIco = document.querySelector('link[rel="icon"][href="favicon.ico"]');
            const manifestLink = document.querySelector('link[rel="manifest"][href="manifest.json"]');

            // 3. Version alignment
            const appVersion = window.APP_VERSION;
            const toolsBadge = document.getElementById('toolsVersionBadge')?.textContent;

            return {
                hasHeaderLogo,
                hasAppleIcon: !!appleIcon,
                hasFav32: !!fav32,
                hasFav16: !!fav16,
                hasFavIco: !!favIco,
                hasManifest: !!manifestLink,
                appVersion,
                toolsBadge
            };
        })()`);
        console.log('v5.9.8 Features verified:', v598Test);

        if (!v598Test.hasHeaderLogo ||
            !v598Test.hasAppleIcon ||
            !v598Test.hasFav32 ||
            !v598Test.hasFav16 ||
            !v598Test.hasFavIco ||
            !v598Test.hasManifest ||
            v598Test.appVersion !== CURRENT_VERSION ||
            !v598Test.toolsBadge?.includes(CURRENT_VERSION)) {
            throw new Error('Test 38: Mascot logo, favicons, or version alignment failed: ' + JSON.stringify(v598Test));
        }

        // Test 39: Web Push Notifications (FCM), Smart Watch Mirroring & Admin Push Hub (v5.9.9)
        console.log('--- Test 39: Web Push Notifications & Admin Push Hub (v5.9.9) ---');
        // Part A: Client Push Notification UI & Lifecycle
        const clientPushTest = await evalJs(`(() => {
            const pushBanner = document.getElementById('pushPromptBanner');
            const hasBanner = !!pushBanner;
            const bannerMascot = pushBanner ? pushBanner.querySelector('img[src="icon-192.png"]') : null;
            const hasBannerMascot = !!bannerMascot;

            const fnGetState = typeof window.getPushPermissionState === 'function';
            const fnRequest = typeof window.requestPushPermission === 'function';
            const fnDismiss = typeof window.dismissPushPrompt === 'function';
            const fnTestNotif = typeof window.testLocalNotification === 'function';
            const fnToggle = typeof window.togglePushNotificationPermission === 'function';

            // Test banner dismiss animation & hiding
            if (fnDismiss) {
                window.dismissPushPrompt(false);
            }
            const bannerDismissing = pushBanner && (pushBanner.classList.contains('opacity-0') || pushBanner.classList.contains('translate-y-20'));

            // Check Profile Settings Drawer Push Toggle
            const pushToggle = document.getElementById('btnTogglePush');
            const hasPushToggle = !!pushToggle;

            return {
                hasBanner,
                hasBannerMascot,
                fnGetState,
                fnRequest,
                fnDismiss,
                fnTestNotif,
                fnToggle,
                bannerDismissing,
                hasPushToggle
            };
        })()`);
        console.log('Client Push UI & Methods verified:', clientPushTest);

        if (!clientPushTest.hasBanner ||
            !clientPushTest.hasBannerMascot ||
            !clientPushTest.fnGetState ||
            !clientPushTest.fnRequest ||
            !clientPushTest.fnDismiss ||
            !clientPushTest.fnTestNotif ||
            !clientPushTest.fnToggle ||
            !clientPushTest.bannerDismissing ||
            !clientPushTest.hasPushToggle) {
            throw new Error('Test 39 Part A: Client Push Notification components failed: ' + JSON.stringify(clientPushTest));
        }

        // Part B: Admin Push Notification Control Hub
        console.log('--- Test 39 Part B: Admin Push Notification Control Hub ---');
        await sendCdp('Page.navigate', { url: 'http://localhost:8195/admin.html' });
        let isPushAdminReady = false;
        for (let i = 0; i < 25; i++) {
            await new Promise(r => setTimeout(r, 200));
            try {
                isPushAdminReady = await evalJs('typeof window.switchAdminTab === "function" && !!document.getElementById("tabBtn_push_hub")');
                if (isPushAdminReady) break;
            } catch (e) {}
        }

        const adminPushTest = await evalJs(`(() => {
            const tabBtn = document.getElementById('tabBtn_push_hub');
            const hasTabBtn = !!tabBtn;

            // Switch to push hub tab
            window.switchAdminTab('push_hub');
            const pushView = document.getElementById('tabView_push_hub');
            const isPushViewVisible = pushView && !pushView.classList.contains('hidden');

            // Check KPIs
            const kpiTotal = document.getElementById('pushKpiTotalDevices');
            const kpiIos = document.getElementById('pushKpiIosDevices');
            const kpiAndroid = document.getElementById('pushKpiAndroidDevices');
            const kpiGuestMember = document.getElementById('pushKpiGuestVsMember');
            const hasKpis = !!(kpiTotal && kpiIos && kpiAndroid && kpiGuestMember);

            // Check Slots Container
            const slotsContainer = document.getElementById('pushSlotsContainer');
            const hasSlotsContainer = !!slotsContainer;

            // Render slots & verify default meal times
            if (window.renderAdminPushSlots) {
                window.renderAdminPushSlots();
            }
            const hasBreakfastSlot = slotsContainer && slotsContainer.innerHTML.includes('มื้อเช้า');
            const hasLunchSlot = slotsContainer && slotsContainer.innerHTML.includes('มื้อเที่ยง');
            const hasDinnerSlot = slotsContainer && slotsContainer.innerHTML.includes('มื้อเย็น');
            const hasStreakSlot = slotsContainer && slotsContainer.innerHTML.includes('เตือนรักษาสถิติ');
            const hasHydrationSlot = slotsContainer && slotsContainer.innerHTML.includes('เตือนจิบน้ำ');

            // Test adding custom message to breakfast slot
            const breakfastInput = document.getElementById('newMsgInput_breakfast');
            if (breakfastInput && window.addPushSlotMessage) {
                breakfastInput.value = 'ทดสอบข้อความมื้อเช้าพิเศษ 🥑';
                window.addPushSlotMessage('breakfast');
            }
            const hasAddedMessage = slotsContainer && slotsContainer.innerHTML.includes('ทดสอบข้อความมื้อเช้าพิเศษ');

            // Check broadcast controls
            const audienceSelect = document.getElementById('broadcastTargetAudience');
            const broadcastTitle = document.getElementById('broadcastPushTitle');
            const broadcastBody = document.getElementById('broadcastPushBody');
            const hasBroadcastInputs = !!(audienceSelect && broadcastTitle && broadcastBody);

            const fnSaveSched = typeof window.saveAdminPushSchedule === 'function';
            const fnSendBroadcast = typeof window.sendAdminPushBroadcast === 'function';
            const fnGenAi = typeof window.generateAiPushMessage === 'function';
            const fnTestSlotNow = typeof window.testPushSlotNow === 'function';

            // Smart Hydration Behavioral Hub Components (v5.9.15)
            const kpiHydroTotal = document.getElementById('hydroKpiTotalUsers');
            const kpiHydroCrit = document.getElementById('hydroKpiCritical');
            const listHydroCrit = document.getElementById('hydroCriticalMsgList');
            const listHydroMod = document.getElementById('hydroModerateMsgList');
            const fnScanHydro = typeof window.scanHydrationBehavior === 'function';
            const fnSaveHydro = typeof window.saveHydrationConfig === 'function';
            const fnTestHydro = typeof window.testHydrationPush === 'function';
            const fnDispatchHydro = typeof window.dispatchPersonalizedHydrationBroadcast === 'function';

            // Admin Micro-Loader & Toast System (v5.9.16)
            const hasMiniLoader = !!document.getElementById('novaMiniLoader');
            const hasToastContainer = !!document.getElementById('toastContainer');
            const fnShowAdminMiniLoader = typeof window.showAdminMiniLoader === 'function';
            const fnShowAdminToast = typeof window.showAdminToast === 'function';

            return {
                hasTabBtn,
                isPushViewVisible,
                hasKpis,
                hasSlotsContainer,
                hasBreakfastSlot,
                hasLunchSlot,
                hasDinnerSlot,
                hasStreakSlot,
                hasHydrationSlot,
                hasAddedMessage,
                hasBroadcastInputs,
                fnSaveSched,
                fnSendBroadcast,
                fnGenAi,
                fnTestSlotNow,
                hasHydroComponents: !!(kpiHydroTotal && kpiHydroCrit && listHydroCrit && listHydroMod),
                fnScanHydro,
                fnSaveHydro,
                fnTestHydro,
                fnDispatchHydro,
                hasMiniLoader,
                hasToastContainer,
                fnShowAdminMiniLoader,
                fnShowAdminToast
            };
        })()`);
        console.log('Admin Push Hub verified:', adminPushTest);

        if (!adminPushTest.hasTabBtn ||
            !adminPushTest.isPushViewVisible ||
            !adminPushTest.hasKpis ||
            !adminPushTest.hasSlotsContainer ||
            !adminPushTest.hasBreakfastSlot ||
            !adminPushTest.hasLunchSlot ||
            !adminPushTest.hasDinnerSlot ||
            !adminPushTest.hasStreakSlot ||
            !adminPushTest.hasHydrationSlot ||
            !adminPushTest.hasAddedMessage ||
            !adminPushTest.hasBroadcastInputs ||
            !adminPushTest.fnSaveSched ||
            !adminPushTest.fnSendBroadcast ||
            !adminPushTest.fnGenAi ||
            !adminPushTest.fnTestSlotNow ||
            !adminPushTest.hasHydroComponents ||
            !adminPushTest.fnScanHydro ||
            !adminPushTest.fnSaveHydro ||
            !adminPushTest.fnTestHydro ||
            !adminPushTest.fnDispatchHydro ||
            !adminPushTest.hasMiniLoader ||
            !adminPushTest.hasToastContainer ||
            !adminPushTest.fnShowAdminMiniLoader ||
            !adminPushTest.fnShowAdminToast) {
            throw new Error('Test 39 Admin: Push hub, Smart Hydration, or Admin Micro-Loader components missing: ' + JSON.stringify(adminPushTest));
        }

        // Test 40: In-App Web Audio API Sound Effects Synthesizer Engine (v5.9.11)
        console.log('--- Test 40: Web Audio API Sound Effects Synthesizer Engine (v5.9.11) ---');
        await sendCdp('Page.navigate', { url: 'http://localhost:8195/' });
        let isMainAppReadyForSound = false;
        for (let i = 0; i < 25; i++) {
            await new Promise(r => setTimeout(r, 200));
            try {
                isMainAppReadyForSound = await evalJs('typeof window.playSound === "function" && !!document.getElementById("btnSoundToggle")');
                if (isMainAppReadyForSound) break;
            } catch (e) {}
        }

        const soundTest = await evalJs(`(() => {
            const btnSound = document.getElementById('btnSoundToggle') || document.getElementById('btnSoundToggleMenu');
            const soundIcon = document.getElementById('soundIcon') || document.getElementById('soundMenuIcon');
            const hasBtn = !!btnSound;
            const hasIcon = !!soundIcon;
            const fnPlaySound = typeof window.playSound === 'function';
            const fnToggleSound = typeof window.toggleSound === 'function';
            const fnRenderSound = typeof window.renderSoundButton === 'function';
            
            // Check initial state
            const initialIcon = soundIcon ? soundIcon.textContent.trim() : '';
            
            // Toggle to mute
            if (fnToggleSound) window.toggleSound();
            const iconAfterMute = soundIcon ? soundIcon.textContent.trim() : '';
            const stateMuted = window.state ? window.state.soundEnabled === false : false;
            
            // Toggle back to unmute
            if (fnToggleSound) window.toggleSound();
            const iconAfterUnmute = soundIcon ? soundIcon.textContent.trim() : '';
            const stateUnmuted = window.state ? window.state.soundEnabled === true : false;
            
            // Test synthesizer triggers (safely without crashing)
            let playSoundPopOk = false;
            let playSoundWaterOk = false;
            try {
                if (fnPlaySound) {
                    window.playSound('pop');
                    playSoundPopOk = true;
                    window.playSound('water');
                    playSoundWaterOk = true;
                }
            } catch (e) {
                console.error(e);
            }

            return {
                hasBtn,
                hasIcon,
                fnPlaySound,
                fnToggleSound,
                fnRenderSound,
                initialIcon,
                iconAfterMute,
                stateMuted,
                iconAfterUnmute,
                stateUnmuted,
                playSoundPopOk,
                playSoundWaterOk
            };
        })()`);
        console.log('Sound effects engine verified:', soundTest);

        if (!soundTest.hasBtn ||
            !soundTest.hasIcon ||
            !soundTest.fnPlaySound ||
            !soundTest.fnToggleSound ||
            soundTest.iconAfterMute !== '🔇' ||
            !soundTest.stateMuted ||
            soundTest.iconAfterUnmute !== '🔊' ||
            !soundTest.stateUnmuted ||
            !soundTest.playSoundPopOk) {
            throw new Error('Test 40: Sound effects synthesizer engine failed: ' + JSON.stringify(soundTest));
        }

        // Test 41: App Tour Modal & Interactive Guide Engine (v5.9.12)
        console.log('--- Test 41: App Tour Modal & Interactive Guide Engine (v5.9.12) ---');
        const tourTest = await evalJs(`(() => {
            const modal = document.getElementById('appTourModal');
            const btnAppTour = document.getElementById('btnAppTour');
            const hasModal = !!modal;
            const hasBtn = !!btnAppTour;
            const fnOpen = typeof window.openAppTourModal === 'function';
            const fnClose = typeof window.closeAppTourModal === 'function';
            const fnNext = typeof window.nextTourSlide === 'function';
            const fnPrev = typeof window.prevTourSlide === 'function';
            const fnGoTo = typeof window.goToTourSlide === 'function';

            // Test opening tour
            if (fnOpen) window.openAppTourModal();
            const isOpen = modal && !modal.classList.contains('hidden');
            const titleEl = document.getElementById('tourSlideTitle');
            const title1 = titleEl ? titleEl.textContent.trim() : '';

            // Test next slide
            if (fnNext) window.nextTourSlide();
            const title2 = titleEl ? titleEl.textContent.trim() : '';

            // Test prev slide
            if (fnPrev) window.prevTourSlide();
            const titleBack1 = titleEl ? titleEl.textContent.trim() : '';

            // Test pet companion slide in tour
            if (fnGoTo) window.goToTourSlide(5);
            const petSlideTitle = titleEl ? titleEl.textContent.trim() : '';
            const hasPetInTour = petSlideTitle.includes('สัตว์เลี้ยง');

            // Test period tracker slide in tour (Slide 7, index 6)
            if (fnGoTo) window.goToTourSlide(6);
            const periodSlideTitle = titleEl ? titleEl.textContent.trim() : '';
            const hasPeriodInTour = periodSlideTitle.includes('ประจำเดือน');

            // Test Health-First UX slide in tour (Slide 8, index 7)
            if (fnGoTo) window.goToTourSlide(7);
            const healthUxSlideTitle = titleEl ? titleEl.textContent.trim() : '';
            const hasHealthUxInTour = healthUxSlideTitle.includes('เช็กอิน') || healthUxSlideTitle.includes('แอปสุขภาพ');

            // Test Sugar & Sodium WHO slide in tour (Slide 9, index 8)
            if (fnGoTo) window.goToTourSlide(8);
            const sugarSodiumSlideTitle = titleEl ? titleEl.textContent.trim() : '';
            const hasSugarSodiumInTour = sugarSodiumSlideTitle.includes('น้ำตาล') && sugarSodiumSlideTitle.includes('โซเดียม');

            // Test Smart Personalized Push slide in tour (Slide 10, index 9)
            if (fnGoTo) window.goToTourSlide(9);
            const smartPushSlideTitle = titleEl ? titleEl.textContent.trim() : '';
            const hasSmartPushInTour = smartPushSlideTitle.includes('แจ้งเตือนอัจฉริยะ');

            // Test closing
            if (fnClose) window.closeAppTourModal();
            const isClosing = modal && !modal.classList.contains('modal-open');

            return {
                hasModal,
                hasBtn,
                fnOpen,
                fnClose,
                fnNext,
                isOpen,
                title1,
                title2,
                titleBack1,
                hasPetInTour,
                hasPeriodInTour,
                hasHealthUxInTour,
                hasSugarSodiumInTour,
                hasSmartPushInTour,
                isClosing
            };
        })()`);
        console.log('App Tour engine verified:', tourTest);

        if (!tourTest.hasModal ||
            !tourTest.hasBtn ||
            !tourTest.fnOpen ||
            !tourTest.isOpen ||
            !tourTest.title1.includes('ยินดีต้อนรับ') ||
            (!tourTest.title2.includes('ติดตั้ง') && !tourTest.title2.includes('ถ่ายรูปอาหาร')) ||
            !tourTest.titleBack1.includes('ยินดีต้อนรับ') ||
            !tourTest.hasPetInTour ||
            !tourTest.hasPeriodInTour ||
            !tourTest.hasHealthUxInTour ||
            !tourTest.hasSugarSodiumInTour ||
            !tourTest.hasSmartPushInTour ||
            !tourTest.isClosing) {
            throw new Error('Test 41: App Tour interactive guide failed: ' + JSON.stringify(tourTest));
        }

        // Test 42: v5.9.18 UX Smoothing & Admin Readiness Verification
        console.log('--- Test 42: v5.9.18 UX Smoothing & Admin Readiness Verification ---');
        const v5918Test = await evalJs(`(() => {
            // 1. Desktop Tools dropdown scrollability
            const toolsMenu = document.getElementById('toolsDropdownMenu');
            const hasToolsMenu = !!toolsMenu;
            const hasMaxH = toolsMenu?.className.includes('max-h-');
            const hasOverflowY = toolsMenu?.className.includes('overflow-y-auto');

            // 2. Custom food form single-click toggle
            const customBody = document.getElementById('customFoodFormBody');
            const customIcon = document.getElementById('customFormToggleIcon');
            const initialCollapsed = customBody?.classList.contains('is-collapsed') || customBody?.classList.contains('hidden');

            // Toggle open on 1st click
            if (typeof window.toggleCustomForm === 'function') {
                window.toggleCustomForm();
            }
            const openAfterClick1 = !customBody?.classList.contains('is-collapsed') && !customBody?.classList.contains('hidden');
            const stateOpenAfterClick1 = state.customFormOpen === true;

            // Toggle close
            if (typeof window.toggleCustomForm === 'function') {
                window.toggleCustomForm();
            }
            const collapsedAfterClick2 = customBody?.classList.contains('is-collapsed');

            return {
                hasToolsMenu,
                hasMaxH,
                hasOverflowY,
                initialCollapsed,
                openAfterClick1,
                stateOpenAfterClick1,
                collapsedAfterClick2
            };
        })()`);
        console.log('v5.9.18 UX Features verified:', v5918Test);

        if (!v5918Test.hasToolsMenu ||
            !v5918Test.hasMaxH ||
            !v5918Test.hasOverflowY ||
            !v5918Test.openAfterClick1 ||
            !v5918Test.stateOpenAfterClick1 ||
            !v5918Test.collapsedAfterClick2) {
            throw new Error('Test 42: v5.9.18 UX smoothing failed: ' + JSON.stringify(v5918Test));
        }

        // Test 42 Part B: Admin Readiness & Connection Splash Gate
        await sendCdp('Page.navigate', { url: 'http://localhost:8195/admin.html' });
        await new Promise(r => setTimeout(r, 600));
        const adminGateTest = await evalJs(`(() => {
            const splash = document.getElementById('adminInitSplash');
            const authGate = document.getElementById('adminAuthGate');
            const statusText = document.getElementById('adminInitStatusText');
            const bar = document.getElementById('adminInitProgressBar');
            const retryBox = document.getElementById('adminInitRetryBox');
            const fnRetry = typeof window.retryAdminInit === 'function';
            const fnTestHydro = typeof window.testHydrationPush === 'function';

            return {
                hasSplash: !!splash,
                hasAuthGate: !!authGate,
                hasStatusText: !!statusText,
                hasBar: !!bar,
                hasRetryBox: !!retryBox,
                fnRetry,
                fnTestHydro
            };
        })()`);
        console.log('Admin Readiness Splash Gate verified:', adminGateTest);

        if (!adminGateTest.hasSplash ||
            !adminGateTest.hasAuthGate ||
            !adminGateTest.hasStatusText ||
            !adminGateTest.hasBar ||
            !adminGateTest.hasRetryBox ||
            !adminGateTest.fnRetry ||
            !adminGateTest.fnTestHydro) {
            throw new Error('Test 42 Part B: Admin Readiness Splash Gate failed: ' + JSON.stringify(adminGateTest));
        }

        // Test 43: v5.9.19 PWA Home Screen Tour, Clean Profile Modal & Preferences Reorganization
        console.log('--- Test 43: v5.9.19 PWA Home Screen, Clean Profile & Preferences Reorganization ---');
        // Navigate back to index.html
        await sendCdp('Page.navigate', { url: 'http://localhost:8195/' });
        for (let i = 0; i < 30; i++) {
            try {
                const ready = await evalJs('document.readyState === "complete" && typeof window.evaluateNovaMood === "function"');
                if (ready) break;
            } catch (e) {}
            await new Promise(r => setTimeout(r, 200));
        }
        await new Promise(r => setTimeout(r, 400));
        const v5919Test = await evalJs(`(() => {
            // 1. Tour slides length is 8 and slide 2 is Home Screen
            const slidesCount = Array.isArray(window.TOUR_SLIDES) ? window.TOUR_SLIDES.length : 0;
            const slide2Title = window.TOUR_SLIDES && window.TOUR_SLIDES[1] ? window.TOUR_SLIDES[1].title : '';

            // 2. Profile Settings Modal must NOT contain push or sound toggles
            const profileModal = document.getElementById('profileSettingsModal');
            const hasPushInProfile = !!profileModal?.querySelector('#btnTogglePush');
            const hasSoundInProfile = !!profileModal?.querySelector('#btnSoundToggle');

            // 3. Tools Dropdown must contain push toggle and sound toggle in preferences section
            const toolsMenu = document.getElementById('toolsDropdownMenu');
            const pushInTools = !!toolsMenu?.querySelector('#btnTogglePush');
            const soundInTools = !!toolsMenu?.querySelector('#btnSoundToggleMenu');
            const pwaInTools = !!toolsMenu?.querySelector('#btnPwaInstall');
            const adminToolsSection = document.getElementById('adminToolsSection');
            const hasAdminSection = !!adminToolsSection;

            // 4. Admin actions (Reset, Export, Import) inside adminToolsSection
            const resetInAdmin = !!adminToolsSection?.querySelector('[onclick*="resetAllData"]');
            const exportInAdmin = !!adminToolsSection?.querySelector('[onclick*="exportData"]');

            return {
                slidesCount,
                slide2Title,
                hasPushInProfile,
                hasSoundInProfile,
                pushInTools,
                soundInTools,
                pwaInTools,
                hasAdminSection,
                resetInAdmin,
                exportInAdmin
            };
        })()`);
        console.log('v5.9.19 Features verified:', v5919Test);

        if (v5919Test.slidesCount < 11 ||
            !v5919Test.slide2Title.includes('ติดตั้ง') ||
            v5919Test.hasPushInProfile ||
            v5919Test.hasSoundInProfile ||
            !v5919Test.pushInTools ||
            !v5919Test.soundInTools ||
            !v5919Test.pwaInTools ||
            !v5919Test.hasAdminSection ||
            !v5919Test.resetInAdmin ||
            !v5919Test.exportInAdmin) {
            throw new Error('Test 43: v5.9.19 PWA Home Screen, Clean Profile & Preferences Reorganization failed: ' + JSON.stringify(v5919Test));
        }

        // Test 44: v5.9.20 Nova Mascot Companion Engine, 4-Tier Guard & Quick Action Hub
        console.log('--- Test 44: v5.9.20 Nova Mascot Companion Engine & 4-Tier Guard ---');
        const mascotTest = await evalJs(`(() => {
            // Ensure defaults in test session
            if (typeof applyRemoteMascotConfig === 'function') {
                applyRemoteMascotConfig({
                    enabled: true,
                    modes: { floatingBubble: true, quickMenu: true, aiChat: true }
                });
            }
            // 1. Elements Exist
            const container = document.getElementById('novaMascotContainer');
            const mascotBtn = document.getElementById('novaMascotBtn');
            const mascotImg = document.getElementById('novaMascotImg');
            const speechBubble = document.getElementById('novaSpeechBubble');
            const quickMenu = document.getElementById('novaQuickMenu');
            const pill = document.getElementById('novaMascotPill');
            const chatModal = document.getElementById('novaChatModal');
            const menuToggle = document.getElementById('btnToggleMascotMenu');

            // 2. Role 1 Mood Evaluator
            const moodData = typeof window.evaluateNovaMood === 'function' ? window.evaluateNovaMood() : null;

            // 3. Role 2 Quick Action Menu
            if (typeof window.toggleNovaQuickMenu === 'function') {
                window.toggleNovaQuickMenu();
            }
            const menuOpen = !quickMenu?.classList.contains('hidden');

            // Test quick water action
            const today = getTodayStr();
            const waterBefore = (state.waterByDate && state.waterByDate[today]) || 0;
            if (typeof window.quickAddWaterFromMascot === 'function') {
                window.quickAddWaterFromMascot();
            }
            const waterAfter = (state.waterByDate && state.waterByDate[today]) || 0;

            // 4. Test Minimize & Restore
            if (typeof window.minimizeNovaMascot === 'function') {
                window.minimizeNovaMascot();
                if (typeof window.renderNovaMascot === 'function') window.renderNovaMascot();
            }
            const isPillVisible = !pill?.classList.contains('hidden');
            const isContainerHidden = container?.classList.contains('hidden');

            if (typeof window.restoreNovaMascot === 'function') {
                window.restoreNovaMascot();
                if (typeof window.renderNovaMascot === 'function') window.renderNovaMascot();
            }
            const isContainerRestored = !container?.classList.contains('hidden');

            // 5. Role 3 Chat Modal & Tier 1 Blocklist Test
            if (typeof window.openNovaChatModal === 'function') {
                window.openNovaChatModal();
            }
            const isChatModalOpen = !chatModal?.classList.contains('hidden');

            // Test Tier 1 Regex Blocklist with off-topic question (coding/crypto)
            let tier1Deflected = false;
            if (typeof window.handleNovaAskSubmit === 'function') {
                window.handleNovaAskSubmit('ช่วยเขียนโค้ด python ให้หน่อย');
                const lastMsg = document.querySelector('#novaChatHistory .mascot-msg-row:last-child');
                tier1Deflected = !!lastMsg?.textContent?.includes('เชี่ยวชาญเฉพาะเรื่องอาหาร');
            }

            // Test Dynamic Local Advice Engine (v5.9.20)
            let localAdviceWorks = false;
            if (typeof window.generateSmartLocalAdvice === 'function') {
                const sampleStats = { remainCal: 450, totalP: 75, targetP: 120, waterGlasses: 4, waterTarget: 8, streak: 3 };
                const shabuAdvice = window.generateSmartLocalAdvice('เย็นนี้กินชาบูได้ไหม', sampleStats);
                const proteinAdvice = window.generateSmartLocalAdvice('โปรตีนยังขาดอยู่ กินอะไรดี', sampleStats);
                localAdviceWorks = shabuAdvice.includes('ชาบู') && proteinAdvice.includes('โปรตีน');
            }

            const isModalOpenBeforeClose = isChatModalOpen;
            if (typeof window.closeNovaChatModal === 'function') {
                window.closeNovaChatModal();
            }

            return {
                hasContainer: !!container,
                hasMascotBtn: !!mascotBtn,
                hasMascotImg: !!mascotImg,
                hasSpeechBubble: !!speechBubble,
                hasQuickMenu: !!quickMenu,
                hasChatModal: !!chatModal,
                hasMenuToggle: !!menuToggle,
                moodData,
                menuOpen,
                waterAdded: waterAfter === waterBefore + 1,
                isPillVisible,
                isContainerHidden,
                isContainerRestored,
                isChatModalOpen: isModalOpenBeforeClose,
                tier1Deflected,
                localAdviceWorks
            };
        })()`);
        console.log('Nova Mascot Companion verified:', mascotTest);

        if (!mascotTest.hasContainer ||
            !mascotTest.hasMascotBtn ||
            !mascotTest.hasMascotImg ||
            !mascotTest.hasSpeechBubble ||
            !mascotTest.hasQuickMenu ||
            !mascotTest.hasChatModal ||
            !mascotTest.hasMenuToggle ||
            !mascotTest.moodData?.mood ||
            !mascotTest.menuOpen ||
            !mascotTest.waterAdded ||
            !mascotTest.isPillVisible ||
            !mascotTest.isContainerHidden ||
            !mascotTest.isContainerRestored ||
            !mascotTest.isChatModalOpen ||
            !mascotTest.tier1Deflected ||
            !mascotTest.localAdviceWorks) {
            throw new Error('Test 44: Nova Mascot Companion failed: ' + JSON.stringify(mascotTest));
        }

        // Test 45: Smart Time-Based Meal Selector & Auto-Sync Engine (v5.9.21)
        console.log('--- Test 45: Smart Time-Based Meal Selector & Auto-Sync Engine (v5.9.21) ---');
        const smartMealTest = await evalJs(`(() => {
            // 1. Check time-based logic mapping
            const dMorning = new Date('2026-10-24T08:30:00');
            const dLunch = new Date('2026-10-24T12:15:00');
            const dDinner = new Date('2026-10-24T18:45:00');
            const dNight = new Date('2026-10-24T22:30:00');
            const dLateNight = new Date('2026-10-24T02:00:00');

            const mMorning = getDefaultMealByTime(dMorning);
            const mLunch = getDefaultMealByTime(dLunch);
            const mDinner = getDefaultMealByTime(dDinner);
            const mNight = getDefaultMealByTime(dNight);
            const mLate = getDefaultMealByTime(dLateNight);

            const isMappingAccurate = mMorning === 'breakfast' &&
                mLunch === 'lunch' &&
                mDinner === 'dinner' &&
                mNight === 'snack' &&
                mLate === 'snack';

            // 2. Test goToToday restores time-based meal
            setActiveMeal('snack');
            goToToday();
            const todayExpected = getDefaultMealByTime();
            const mealAfterGoToToday = state.activeMeal;
            const matchesTodayMeal = mealAfterGoToToday === todayExpected;

            // 3. Test onDateChange past day vs today
            onDateChange('2026-10-10');
            const pastMeal = state.activeMeal;
            onDateChange(getTodayStr());
            const restoredTodayMeal = state.activeMeal;
            const pastVsTodayAccurate = pastMeal === 'breakfast' && restoredTodayMeal === todayExpected;

            // 4. Test autoSyncMealByTime function
            const hasAutoSync = typeof autoSyncMealByTime === 'function';

            return {
                isMappingAccurate,
                mMorning,
                mLunch,
                mDinner,
                mNight,
                mLate,
                matchesTodayMeal,
                pastVsTodayAccurate,
                hasAutoSync
            };
        })()`);
        console.log('Smart Time-Based Meal Selector verified:', smartMealTest);

        if (!smartMealTest.isMappingAccurate ||
            !smartMealTest.matchesTodayMeal ||
            !smartMealTest.pastVsTodayAccurate ||
            !smartMealTest.hasAutoSync) {
            throw new Error('Test 45: Smart Time-Based Meal Selector failed: ' + JSON.stringify(smartMealTest));
        }

        // Test 46: MeowNova Remote Control Hub, Granular Modes & Zero-Token Policy (v5.9.25)
        console.log('--- Test 46: MeowNova Remote Control Hub, Modes & Zero-Token Policy (v5.9.25) ---');
        const remoteConfigTest = await evalJs(`(() => {
            // Test User Avatar rendering in Chat
            const chatHistory = document.getElementById('novaChatHistory');
            if (window.state) {
                window.state.userAvatarUrl = 'https://example.com/mock-avatar-user.jpg';
            }
            if (typeof window.appendUserMessage === 'function') {
                window.appendUserMessage('ทดสอบข้อความพร้อมรูปโปรไฟล์จริง');
            }
            const lastMsg = chatHistory ? chatHistory.lastElementChild : null;
            const userImg = lastMsg ? lastMsg.querySelector('img.user-avatar-in-chat') : null;
            const hasUserAvatarImg = !!userImg && userImg.src.includes('mock-avatar-user.jpg');

            // 1. Test applyRemoteMascotConfig - Feature Modes (v5.9.24)
            // Test Disable Bubble Mode
            applyRemoteMascotConfig({
                modes: { floatingBubble: false }
            });
            showNovaSpeechBubble('ทดสอบบับเบิ้ลขณะปิด');
            const bubbleEl = document.getElementById('novaSpeechBubble');
            const bubbleBlockedWhenDisabled = bubbleEl?.classList.contains('hidden');

            // Test Disable Quick Menu Mode (Quick Actions off, AI Chat stays ON) - v5.9.25
            const chatModalEl = document.getElementById('novaChatModal');
            applyRemoteMascotConfig({
                modes: { quickMenu: false, aiChat: true }
            });
            // When quickMenu is false and aiChat is true, clicking mascot directly opens AI chat
            toggleNovaQuickMenu();
            const directChatOpensWhenQuickMenuOff = !chatModalEl?.classList.contains('hidden');
            if (typeof closeNovaChatModal === 'function') closeNovaChatModal();

            // Test Both Quick Menu and AI Chat disabled
            applyRemoteMascotConfig({
                modes: { quickMenu: false, aiChat: false }
            });
            toggleNovaQuickMenu();
            const quickMenuEl = document.getElementById('novaQuickMenu');
            const quickMenuBlockedWhenDisabled = quickMenuEl?.classList.contains('hidden');

            // Ensure modal is closed before testing blocked open
            if (chatModalEl) {
                chatModalEl.classList.add('hidden');
                chatModalEl.classList.remove('modal-open');
                chatModalEl.style.display = 'none';
            }

            // Test Disable AI Chat Mode
            applyRemoteMascotConfig({
                modes: { aiChat: false }
            });
            openNovaChatModal();
            const chatBlockedWhenDisabled = chatModalEl?.classList.contains('hidden') || chatModalEl?.style.display === 'none';

            // Restore modes to true
            applyRemoteMascotConfig({
                modes: { floatingBubble: true, quickMenu: true, aiChat: true }
            });

            // 2. Test applyRemoteMascotConfig - kill switch
            if (typeof applyRemoteMascotConfig === 'function') {
                applyRemoteMascotConfig({ enabled: false });
            }
            const containerHiddenOnKill = document.getElementById('novaMascotContainer')?.classList.contains('hidden');
            const pillHiddenOnKill = document.getElementById('novaMascotPill')?.classList.contains('hidden');

            // 3. Test applyRemoteMascotConfig - custom speech broadcast
            if (typeof applyRemoteMascotConfig === 'function') {
                applyRemoteMascotConfig({
                    enabled: true,
                    customBroadcast: 'สวัสดีชาว NovaFit Pro เมี้ยว! 🥑✨',
                    quickWaterDose: 300,
                    forceLocalOnly: true
                });
            }
            const moodData = typeof evaluateNovaMood === 'function' ? evaluateNovaMood() : null;
            const broadcastWorks = moodData?.text === 'สวัสดีชาว NovaFit Pro เมี้ยว! 🥑✨';

            const cfg = typeof getRemoteMascotConfig === 'function' ? getRemoteMascotConfig() : null;
            const doseUpdated = cfg?.quickWaterDose === 300;
            const forceLocalUpdated = cfg?.forceLocalOnly === true;

            // Restore defaults
            if (typeof applyRemoteMascotConfig === 'function') {
                applyRemoteMascotConfig({
                    enabled: true,
                    customBroadcast: '',
                    quickWaterDose: 250,
                    forceLocalOnly: false,
                    modes: { floatingBubble: true, quickMenu: true, aiChat: true }
                });
            }

            return {
                hasUserAvatarImg,
                bubbleBlockedWhenDisabled,
                directChatOpensWhenQuickMenuOff,
                quickMenuBlockedWhenDisabled,
                chatBlockedWhenDisabled,
                containerHiddenOnKill,
                pillHiddenOnKill,
                broadcastWorks,
                doseUpdated,
                forceLocalUpdated
            };
        })()`);
        console.log('MeowNova Remote Config & Granular Modes verified:', remoteConfigTest);

        if (!remoteConfigTest.hasUserAvatarImg ||
            !remoteConfigTest.bubbleBlockedWhenDisabled ||
            !remoteConfigTest.directChatOpensWhenQuickMenuOff ||
            !remoteConfigTest.quickMenuBlockedWhenDisabled ||
            !remoteConfigTest.chatBlockedWhenDisabled ||
            !remoteConfigTest.containerHiddenOnKill ||
            !remoteConfigTest.pillHiddenOnKill ||
            !remoteConfigTest.broadcastWorks ||
            !remoteConfigTest.doseUpdated ||
            !remoteConfigTest.forceLocalUpdated) {
            throw new Error('Test 46: MeowNova Remote Config, Modes, or User Avatar failed: ' + JSON.stringify(remoteConfigTest));
        }

        // Test 47: Admin Smart Search, Real Active User Filtering & Ghost Guest Purge (v5.9.26)
        console.log('--- Test 47: Admin Smart Search & Real Active User Standards (v5.9.26) ---');
        await sendCdp('Page.navigate', { url: 'http://localhost:8195/admin.html' });
        await new Promise(r => setTimeout(r, 600));

        const adminV5926Test = await evalJs(`(async () => {
            const hasSmartSearchFn = typeof window.executeAdminSmartSearch === 'function';
            const hasAiModalFn = typeof window.openAdminAiInsightModal === 'function';
            const hasCleanGhostFn = typeof window.cleanUpGhostGuests === 'function';
            const searchInput = document.getElementById('adminUserSearch');
            const btnActiveFilter = document.getElementById('btnFilterUserActive');
            const btnCleanGhost = document.getElementById('btnCleanGhostGuests');
            const aiInsightModal = document.getElementById('adminAiInsightModal');

            // 1. Mock users data with real active and ghost guests
            window.allUsersData = [
                {
                    uid: 'user_active_1',
                    displayName: 'สมชาย รักสุขภาพ',
                    email: 'somchai@fit.com',
                    isGuest: false,
                    isRealActive: true,
                    state: {
                        streakDays: 7,
                        prestigeFrame: 'silver',
                        logsByDate: { '2026-10-25': [{ name: 'สลัดอกไก่', cal: 350 }] }
                    }
                },
                {
                    uid: 'guest_ghost_1',
                    displayName: 'ผู้ใช้ทั่วไป (Ghost Device)',
                    email: 'ผู้ใช้ทั่วไป (ไม่ระบุตัวตน)',
                    isGuest: true,
                    isRealActive: false,
                    state: { logsByDate: {}, waterByDate: {} }
                }
            ];

            // 2. Test Smart NLP Search: 'อยากดูข้อมูลของ user สมชาย'
            searchInput.value = 'อยากดูข้อมูลของ user สมชาย';
            await window.executeAdminSmartSearch();
            const inspectModal = document.getElementById('userInspectModal');
            const inspectName = document.getElementById('inspectUserName')?.textContent;
            const inspectBodyHtml = document.getElementById('inspectUserBody')?.innerHTML || '';
            const isInspectOpen = !inspectModal.classList.contains('hidden');
            const hasStreakBadge = inspectBodyHtml.includes('สตรีคต่อเนื่อง') && inspectBodyHtml.includes('7 วัน');
            const hasFrameBadge = inspectBodyHtml.includes('Silver Striker');
            window.closeUserInspectModal();

            // 3. Test Active Users Filter
            window.setUserTypeFilter('active');
            const tbodyHtml = document.getElementById('usersTableBody').innerHTML;
            const hasActiveUser = tbodyHtml.includes('สมชาย รักสุขภาพ');
            const ghostHidden = !tbodyHtml.includes('Ghost Device');

            // 4. Test AI Insight Modal display
            window.openAdminAiInsightModal('ใคร streak สูงสุด', '🏆 สมชาย รักสุขภาพ (7 วัน)');
            const isAiModalOpen = !aiInsightModal.classList.contains('hidden');
            window.closeAdminAiInsightModal();

            return {
                hasSmartSearchFn,
                hasAiModalFn,
                hasCleanGhostFn,
                hasSearchInput: !!searchInput,
                hasBtnActive: !!btnActiveFilter,
                hasBtnClean: !!btnCleanGhost,
                isInspectOpen,
                inspectName,
                hasStreakBadge,
                hasFrameBadge,
                hasActiveUser,
                ghostHidden,
                isAiModalOpen
            };
        })()`);
        console.log('Admin v5.9.26 Features verified:', adminV5926Test);

        if (!adminV5926Test.hasSmartSearchFn ||
            !adminV5926Test.hasAiModalFn ||
            !adminV5926Test.hasCleanGhostFn ||
            !adminV5926Test.hasBtnActive ||
            !adminV5926Test.hasBtnClean ||
            !adminV5926Test.isInspectOpen ||
            !adminV5926Test.hasStreakBadge ||
            !adminV5926Test.hasFrameBadge ||
            !adminV5926Test.hasActiveUser ||
            !adminV5926Test.ghostHidden ||
            !adminV5926Test.isAiModalOpen) {
            throw new Error('Test 47: Admin v5.9.26 features failed: ' + JSON.stringify(adminV5926Test));
        }

        // Test 48: PWA Preloader Self-Dismissing Controller & Real-Time Maintenance Mode (v5.9.28)
        console.log('--- Test 48: PWA Preloader Self-Dismissing Controller & Real-Time Maintenance Mode (v5.9.28) ---');
        const v5928Test = await evalJs(`(() => {
            const tabBtnMaintenance = document.getElementById('tabBtn_maintenance');
            const tabViewMaintenance = document.getElementById('tabView_maintenance');
            const toggleSwitch = document.getElementById('maintenanceToggleSwitch');
            const allowAdminSwitch = document.getElementById('maintenanceAllowAdminSwitch');
            const msgInput = document.getElementById('maintenanceMessageInput');
            const timeInput = document.getElementById('maintenanceEstimatedTimeInput');
            const liveBadge = document.getElementById('maintenanceStatusLiveBadge');

            const hasTabBtn = !!tabBtnMaintenance;
            const hasTabView = !!tabViewMaintenance;
            const hasInputs = !!(toggleSwitch && allowAdminSwitch && msgInput && timeInput && liveBadge);
            const hasLoadFn = typeof window.loadAdminMaintenanceConfig === 'function';
            const hasSaveFn = typeof window.saveAdminMaintenanceConfig === 'function';
            const hasTplFn = typeof window.setMaintenanceTemplate === 'function';
            const hasPreviewFn = typeof window.previewMaintenanceScreen === 'function';

            // Test Tab Switching to Maintenance Hub
            window.switchAdminTab('maintenance');
            const isTabVisible = !tabViewMaintenance.classList.contains('hidden');

            // Test Template population
            window.setMaintenanceTemplate(1);
            const tpl1Populated = msgInput.value.includes('อัปเกรดระบบสู่เวอร์ชันใหม่') && timeInput.value === '18:00 น.';

            return {
                hasTabBtn,
                hasTabView,
                hasInputs,
                hasLoadFn,
                hasSaveFn,
                hasTplFn,
                hasPreviewFn,
                isTabVisible,
                tpl1Populated
            };
        })()`);
        console.log('Admin Maintenance Mode Hub verified:', v5928Test);

        if (!v5928Test.hasTabBtn ||
            !v5928Test.hasTabView ||
            !v5928Test.hasInputs ||
            !v5928Test.hasLoadFn ||
            !v5928Test.hasSaveFn ||
            !v5928Test.hasTplFn ||
            !v5928Test.hasPreviewFn ||
            !v5928Test.isTabVisible ||
            !v5928Test.tpl1Populated) {
            throw new Error('Test 48: Admin Maintenance Hub failed: ' + JSON.stringify(v5928Test));
        }

        // Test Main App Preloader & Maintenance Screen Elements
        await sendCdp('Page.navigate', { url: `http://localhost:${PORT}/` });
        for (let i = 0; i < 30; i++) {
            await new Promise(r => setTimeout(r, 200));
            try {
                const ready = await evalJs('typeof window.applyMaintenanceConfig === "function"');
                if (ready) break;
            } catch (e) {}
        }

        const clientMaintTest = await evalJs(`(() => {
            const preloader = document.getElementById('novaAppPreloader');
            const maintModal = document.getElementById('novaMaintenanceModal');
            const maintMsg = document.getElementById('maintenanceNoticeMessage');
            const maintTime = document.getElementById('maintenanceEstimatedTime');
            const estBox = document.getElementById('maintenanceEstimatedBox');

            const hasPreloader = !!preloader;
            const hasDismissFn = typeof window.dismissAppPreloader === 'function';
            const hasMaintModal = !!maintModal;
            const hasApplyMaintFn = typeof window.applyMaintenanceConfig === 'function';

            // Simulate Maintenance Mode activation on client
            window.applyMaintenanceConfig({
                enabled: true,
                message: 'กำลังปิดปรับปรุงระบบชั่วคราวเพื่ออัปเกรดความเร็ว',
                estimatedTime: '20:00 น.',
                allowAdmin: true
            });

            const isMaintModalVisible = !maintModal.classList.contains('hidden');
            const msgMatches = maintMsg.textContent.includes('กำลังปิดปรับปรุงระบบชั่วคราว');
            const timeMatches = maintTime.textContent === '20:00 น.';

            // Dismiss maintenance modal
            window.applyMaintenanceConfig({ enabled: false });
            const isMaintModalHidden = maintModal.classList.contains('hidden');

            return {
                hasPreloader,
                hasDismissFn,
                hasMaintModal,
                hasApplyMaintFn,
                isMaintModalVisible,
                msgMatches,
                timeMatches,
                isMaintModalHidden
            };
        })()`);
        console.log('Client Preloader & Maintenance Screen verified:', clientMaintTest);

        if (!clientMaintTest.hasPreloader ||
            !clientMaintTest.hasDismissFn ||
            !clientMaintTest.hasMaintModal ||
            !clientMaintTest.hasApplyMaintFn ||
            !clientMaintTest.isMaintModalVisible ||
            !clientMaintTest.msgMatches ||
            !clientMaintTest.timeMatches ||
            !clientMaintTest.isMaintModalHidden) {
            throw new Error('Test 48: Client Preloader / Maintenance modal failed: ' + JSON.stringify(clientMaintTest));
        }

        // Test 49: Smart Protein Cap (2.2 g/kg) & Body Recomposition (-12%) Macro Engine (v5.9.29)
        console.log('Running Test 49: Smart Protein Cap (2.2 g/kg) & Body Recomposition (-12%)...');
        const smartMacroTest = await evalJs(`(() => {
            const backupProfile = JSON.parse(JSON.stringify(state.profile));
            const backupWeights = JSON.parse(JSON.stringify(state.weightsByDate || {}));
            const backupDayType = JSON.parse(JSON.stringify(state.dayTypeByDate || {}));

            // Clear weight overrides so profile weight 68 kg is used directly
            state.weightsByDate = {};
            state.dayTypeByDate = {};
            state.profile = {
                gender: 'male',
                age: 33,
                weight: 68,
                height: 178,
                activity: 1.55,
                goalDiff: -20,
                smartProteinCap: true,
                macros: { p: 35, c: 40, f: 25 }
            };
            renderAll();
            const cutCapped = getCalculatedTargets();
            const dashBadgeVisible = !document.getElementById('dashboardSmartCapBadge').classList.contains('hidden');

            // Toggle Smart Cap OFF -> should return raw 177g protein
            toggleSmartProteinCap();
            const cutUncapped = getCalculatedTargets();

            // Toggle Smart Cap back ON and switch to Recomp (-12%)
            setGoalPreset(-12);
            const recompTargets = getCalculatedTargets();
            const recompBtnActive = document.getElementById('goalRecomp').className.includes('bg-emerald-500');

            // Test Female 49 kg, 157 cm, age 35, light activity (1.375), Cut (-20%), Balanced (30/40/30)
            // Also verify syncProfileInput('weight', 49) overrides any stale daily weight!
            state.weightsByDate = { [getTodayStr()]: 65 };
            state.profile = {
                gender: 'female',
                age: 35,
                weight: 65,
                height: 157,
                activity: 1.375,
                goalDiff: -20,
                smartProteinCap: true,
                macros: { p: 30, c: 40, f: 30 }
            };
            syncProfileInput('weight', 49);
            const femaleBal = getCalculatedTargets();

            // Restore state
            state.profile = backupProfile;
            state.weightsByDate = backupWeights;
            state.dayTypeByDate = backupDayType;
            renderAll();

            return {
                cutCappedBmr: cutCapped.bmr,
                cutCappedTdee: cutCapped.tdee,
                cutCappedCal: cutCapped.targetCal,
                cutCappedP: cutCapped.pGram,
                cutCappedC: cutCapped.cGram,
                cutCappedF: cutCapped.fGram,
                isCapped: cutCapped.proteinCapped,
                dashBadgeVisible,
                uncappedP: cutUncapped.pGram,
                recompCal: recompTargets.targetCal,
                recompP: recompTargets.pGram,
                recompC: recompTargets.cGram,
                recompF: recompTargets.fGram,
                recompBtnActive,
                femaleBmr: femaleBal.bmr,
                femaleTdee: femaleBal.tdee,
                femaleCal: femaleBal.targetCal,
                femaleP: femaleBal.pGram,
                femaleC: femaleBal.cGram,
                femaleF: femaleBal.fGram
            };
        })()`);
        console.log('Smart Macro & Body Recomp Engine verified:', smartMacroTest);

        if (smartMacroTest.cutCappedBmr !== 1633 ||
            smartMacroTest.cutCappedTdee !== 2531 ||
            smartMacroTest.cutCappedCal !== 2025 ||
            smartMacroTest.cutCappedP !== 150 ||
            smartMacroTest.cutCappedC !== 230 ||
            smartMacroTest.cutCappedF !== 56 ||
            !smartMacroTest.isCapped ||
            !smartMacroTest.dashBadgeVisible ||
            smartMacroTest.uncappedP !== 177 ||
            smartMacroTest.recompCal !== 2227 ||
            smartMacroTest.recompP !== 150 ||
            smartMacroTest.recompC !== 268 ||
            !smartMacroTest.recompBtnActive ||
            smartMacroTest.femaleBmr !== 1135 ||
            smartMacroTest.femaleTdee !== 1561 ||
            smartMacroTest.femaleCal !== 1249 ||
            smartMacroTest.femaleP !== 78 ||
            smartMacroTest.femaleC !== 141 ||
            smartMacroTest.femaleF !== 42) {
            throw new Error('Test 49: Smart Macro / Recomp calculation failed: ' + JSON.stringify(smartMacroTest));
        }

        // Test 50: v5.9.30 Smart Suite (AI Label Scanner, BMR Safety Guard, Streak Freeze Shield & Central Food DB Sync)
        console.log('Running Test 50: v5.9.30 Smart Suite Verification...');
        const smartSuiteTest = await evalJs(`(() => {
            // 1. AI Nutrition Label Scanner & Portion Multiplier
            switchAiModalTab('label');
            const labelTabActive = !document.getElementById('aiLabelModeBanner').classList.contains('hidden');
            renderAiAnalysisResult({
                foodName: 'อกไก่นุ่ม 7-Eleven (CP)',
                servingSize: '1 ชิ้น (90g)',
                cal: 110,
                p: 20,
                c: 2,
                f: 2,
                ingredients: ['110 kcal'],
                healthyTip: 'โปรตีนสูง'
            }, true);
            setAiResultPortionMultiplier(2);
            const doubledCal = Number(document.getElementById('aiResCal').value);
            const doubledP = Number(document.getElementById('aiResP').value);
            switchAiModalTab('photo');

            // 2. Medical BMR Safety Guard
            const backupProfile = JSON.parse(JSON.stringify(state.profile));
            state.profile = {
                gender: 'female',
                age: 35,
                weight: 49,
                height: 157,
                activity: 1.2,
                goalDiff: -20,
                smartProteinCap: true,
                macros: { p: 30, c: 40, f: 30 }
            };
            renderAll();
            const belowBmrTarget = getCalculatedTargets();
            const bmrBannerShown = !document.getElementById('dashboardBmrSafetyBanner').classList.contains('hidden');
            applyBmrSafetyFloor();
            const safeBmrTarget = getCalculatedTargets();
            state.profile = backupProfile;
            renderAll();

            // 3. Streak Freeze Shield & Make-up Recovery
            const today = new Date(getTodayStr() + 'T00:00:00');
            const toIso = (d) => {
                const yr = d.getFullYear();
                const mo = String(d.getMonth() + 1).padStart(2, '0');
                const da = String(d.getDate()).padStart(2, '0');
                return yr + '-' + mo + '-' + da;
            };
            const d1 = new Date(today); d1.setDate(d1.getDate() - 1); const yestStr = toIso(d1);
            const d2 = new Date(today); d2.setDate(d2.getDate() - 2); const twoDaysAgoStr = toIso(d2);

            const backupLogs = JSON.parse(JSON.stringify(state.logsByDate || {}));
            state.streakFreeze = { month: getTodayStr().slice(0, 7), shieldsRemaining: 2, maxShields: 2, frozenDates: [] };
            state.logsByDate = {
                [twoDaysAgoStr]: [{ name: 'อกไก่ย่าง', cal: 250, p: 45, c: 0, f: 5 }],
                [getTodayStr()]: [{ name: 'ไข่ต้ม', cal: 140, p: 12, c: 1, f: 10 }]
            };
            const protectedStreak = calculateVerifiedStreak(state.logsByDate, getTodayStr());
            const shieldsAfterFreeze = state.streakFreeze.shieldsRemaining;

            // Log make-up meal for yesterday -> should refund shield back to 2!
            state.logsByDate[yestStr] = [{ name: 'สลัดอกไก่', cal: 300, p: 30, c: 15, f: 12 }];
            const recoveredStreak = calculateVerifiedStreak(state.logsByDate, getTodayStr());
            const shieldsAfterRefund = state.streakFreeze.shieldsRemaining;
            state.logsByDate = backupLogs;

            // 4. Admin Central Food DB Live Merge
            applyCentralFoodsFromCloud([
                { id: 'cf_test_711', name: 'อกไก่นุ่มพริกสด 7-Eleven', category: 'healthy', servingSize: '1 ซอง (90g)', calories: 110, protein: 20, carbs: 2, fat: 2 }
            ]);
            const healthyCat = FOOD_DATABASE.categories.find(c => c.id === 'healthy');
            const centralMerged = healthyCat && healthyCat.foods.some(f => f.name === 'อกไก่นุ่มพริกสด 7-Eleven');

            return {
                labelTabActive,
                doubledCal,
                doubledP,
                wasBelowBmr: belowBmrTarget.isBelowBmr,
                bmrBannerShown,
                safeAfterFloor: !safeBmrTarget.isBelowBmr && safeBmrTarget.targetCal >= safeBmrTarget.bmr,
                protectedStreak,
                shieldsAfterFreeze,
                recoveredStreak,
                shieldsAfterRefund,
                centralMerged
            };
        })()`);
        console.log('v5.9.30 Smart Suite verified:', smartSuiteTest);

        if (!smartSuiteTest.labelTabActive ||
            smartSuiteTest.doubledCal !== 220 ||
            smartSuiteTest.doubledP !== 40 ||
            !smartSuiteTest.wasBelowBmr ||
            !smartSuiteTest.bmrBannerShown ||
            !smartSuiteTest.safeAfterFloor ||
            smartSuiteTest.protectedStreak !== 3 ||
            smartSuiteTest.shieldsAfterFreeze !== 1 ||
            smartSuiteTest.recoveredStreak !== 3 ||
            smartSuiteTest.shieldsAfterRefund !== 2 ||
            !smartSuiteTest.centralMerged) {
            throw new Error('Test 50: v5.9.30 Smart Suite verification failed: ' + JSON.stringify(smartSuiteTest));
        }

        // Test 51: Visual Share Card Engine Verification (Phase 2 Modularization)
        console.log('--- Test 51: Visual Share Card Modal & HTML5 Canvas Engine ---');
        await evalJs('openShareCardModal()');
        const isShareModalOpen = await evalJs('!document.getElementById("shareCardModal").classList.contains("hidden")');
        const shareCanvasW = await evalJs('document.getElementById("shareCardCanvas").width');
        const shareCanvasH = await evalJs('document.getElementById("shareCardCanvas").height');
        await evalJs('closeShareCardModal()');
        const isShareModalClosed = await evalJs('document.getElementById("shareCardModal").classList.contains("hidden")');
        console.log('Share card modal verified:', { isShareModalOpen, shareCanvasW, shareCanvasH, isShareModalClosed });
        if (!isShareModalOpen || shareCanvasW !== 1080 || shareCanvasH !== 1420 || !isShareModalClosed) {
            throw new Error('Test 51: Visual Share Card Engine verification failed!');
        }

        // Test 52: Meal Combos & Visual Editor Engine Verification (Phase 5 Modularization)
        console.log('--- Test 52: Meal Combos & Visual Editor Engine ---');
        await evalJs('openMealComboEditor()');
        const isComboModalOpen = await evalJs('!document.getElementById("mealComboEditModal").classList.contains("hidden")');
        const hasSearchFn = await evalJs('typeof window.onComboFoodSearchInput === "function"');
        const hasApplyFn = await evalJs('typeof window.applyMealCombo === "function"');
        const hasCopyFn = await evalJs('typeof window.copyMealFromYesterday === "function"');
        await evalJs('closeMealComboEditor()');
        const isComboModalClosed = await evalJs('document.getElementById("mealComboEditModal").classList.contains("hidden")');
        console.log('Meal combo editor verified:', { isComboModalOpen, hasSearchFn, hasApplyFn, hasCopyFn, isComboModalClosed });
        if (!isComboModalOpen || !hasSearchFn || !hasApplyFn || !hasCopyFn || !isComboModalClosed) {
            throw new Error('Test 52: Meal Combos Engine verification failed!');
        }

        // Test 53: Supplements & Vitamins Engine Verification (Phase 6 Modularization)
        console.log('--- Test 53: Supplements & Vitamins Standalone Engine ---');
        await evalJs('openAddSupplementModal()');
        const isSuppModalOpen = await evalJs('!document.getElementById("addSupplementModal").classList.contains("hidden")');
        const hasRenderSupp = await evalJs('typeof window.renderSupplements === "function"');
        const hasToggleSupp = await evalJs('typeof window.toggleSupplement === "function"');
        const hasDeleteSupp = await evalJs('typeof window.deleteSupplement === "function"');
        const hasRestoreSupp = await evalJs('typeof window.restoreDefaultSupplements === "function"');
        await evalJs('closeAddSupplementModal()');
        await new Promise(r => setTimeout(r, 450));
        const isSuppModalClosed = await evalJs('document.getElementById("addSupplementModal").classList.contains("hidden")');
        console.log('Supplements standalone engine verified:', { isSuppModalOpen, hasRenderSupp, hasToggleSupp, hasDeleteSupp, hasRestoreSupp, isSuppModalClosed });
        if (!isSuppModalOpen || !hasRenderSupp || !hasToggleSupp || !hasDeleteSupp || !hasRestoreSupp || !isSuppModalClosed) {
            throw new Error('Test 53: Supplements & Vitamins Engine verification failed!');
        }

        // Test 54: Nova Mascot & Living Companion Water Sync & Speech Diversity Engine
        console.log('--- Test 54: MeowNova Water Sync & Speech Diversity Engine ---');
        const diversityTest = await evalJs(`(() => {
            const today = typeof getTodayStr === 'function' ? getTodayStr() : (window.getTodayStr ? window.getTodayStr() : '2026-10-31');
            
            // 1. Set water to 3 glasses directly
            window.state.waterByDate[today] = 3;
            if (typeof window.renderNovaMascot === 'function') window.renderNovaMascot();
            const metricsAt3 = typeof window.getNovaContextMetrics === 'function' ? window.getNovaContextMetrics() : null;
            
            // 2. Adjust water +3 glasses via window.adjustWater
            if (typeof window.adjustWater === 'function') {
                window.adjustWater(3);
            }
            const metricsAt6 = typeof window.getNovaContextMetrics === 'function' ? window.getNovaContextMetrics() : null;
            
            // 3. Test backward-compatibility window.addWater
            const waterBeforeAdd = window.state.waterByDate[today];
            if (typeof window.addWater === 'function') {
                window.addWater(1);
            }
            const waterAfterAdd = window.state.waterByDate[today];

            // 4. Test Living Companion Speech Diversity with LRU (no immediate repeat)
            const msgs = [];
            for (let i = 0; i < 5; i++) {
                msgs.push(window.getVariedCompanionMessage('water_near_target', {
                    currentGlasses: 6, targetGlasses: 8, currentWaterMl: 1500, remainingGlasses: 2
                }));
            }
            const allDifferentInFive = new Set(msgs).size >= 3;

            // 5. Test Cheerful Quotes LRU Diversity
            const quotes = [];
            for (let i = 0; i < 5; i++) {
                quotes.push(window.getVariedCheerfulQuote().msg);
            }
            const quotesDiverse = new Set(quotes).size >= 3;

            return {
                waterAt3: metricsAt3?.waterGlasses === 3,
                waterAt6: metricsAt6?.waterGlasses === 6,
                addWaterWorks: waterAfterAdd === waterBeforeAdd + 1,
                hasMetrics: !!metricsAt6,
                allDifferentInFive,
                quotesDiverse
            };
        })()`);
        console.log('MeowNova Water Sync & Speech Diversity verified:', diversityTest);
        if (!diversityTest.waterAt3 || !diversityTest.waterAt6 || !diversityTest.addWaterWorks || !diversityTest.allDifferentInFive || !diversityTest.quotesDiverse) {
            throw new Error('Test 54: MeowNova Water Sync & Speech Diversity verification failed: ' + JSON.stringify(diversityTest));
        }

        // --- Test 55: Food Search Tap & Auto-Dismiss Toast Engine without Focus Loss or Deadlock (v5.9.32) ---
        console.log('--- Test 55: Food Search Tap & Auto-Dismiss Toast Engine (v5.9.32) ---');
        const foodSearchToastTest = await evalJs(`(() => {
            if (typeof window.setMobileHealthTab === 'function') window.setMobileHealthTab('food', { scrollToTop: false });
            const container = document.getElementById('toastContainer');
            const searchInput = document.getElementById('foodSearchInput');
            const btnClear = document.getElementById('btnClearSearch');

            // 1. Test search input and clear button
            searchInput.value = 'กะเพราไก่';
            if (typeof window.onSearchFood === 'function') window.onSearchFood('กะเพราไก่');
            const hasBtnClearShown = !btnClear.classList.contains('hidden');

            // 2. Test clearFoodSearch focuses input and clears query
            if (typeof window.clearFoodSearch === 'function') window.clearFoodSearch();
            const valAfterClear = searchInput.value;
            const isBtnClearHidden = btnClear.classList.contains('hidden');
            const isInputFocused = document.activeElement === searchInput;

            // 3. Test addFoodItem timestamp debounce & RAF decoupling
            const today = typeof window.getTodayStr === 'function' ? window.getTodayStr() : new Date().toISOString().split('T')[0];
            const logsBefore = (window.state.logsByDate[today] || []).length;
            if (typeof window.addFoodItem === 'function') {
                window.addFoodItem('ไข่ต้มทดสอบ', 6, 1, 5, 75, 'breakfast', 1);
            }
            const logsAfter = (window.state.logsByDate[today] || []).length;
            const toastElement = container ? container.lastElementChild : null;
            const hasToastMsg = toastElement && toastElement.textContent.includes('ไข่ต้มทดสอบ');
            const hasTouchManipulation = toastElement && toastElement.className.includes('touch-manipulation');

            // 4. Test instant tap-to-dismiss on toast element
            let dismissedOnTap = false;
            if (toastElement) {
                toastElement.click();
                dismissedOnTap = !container.contains(toastElement);
            }

            // 5. Test showToast hard limit and stale cleanup
            if (typeof window.showToast === 'function') {
                window.showToast('ข้อความทดสอบ 1');
                window.showToast('ข้อความทดสอบ 2');
            }
            const activeToastsCount = container ? container.children.length : 0;

            return {
                hasBtnClearShown,
                valAfterClear: valAfterClear === '',
                isBtnClearHidden,
                isInputFocused,
                foodAdded: logsAfter === logsBefore + 1,
                hasToastMsg,
                hasTouchManipulation,
                dismissedOnTap,
                activeToastsCount: activeToastsCount <= 2
            };
        })()`);
        console.log('Food Search Tap & Auto-Dismiss Toast Engine verified:', foodSearchToastTest);
        if (!foodSearchToastTest.hasBtnClearShown ||
            !foodSearchToastTest.valAfterClear ||
            !foodSearchToastTest.isBtnClearHidden ||
            !foodSearchToastTest.foodAdded ||
            !foodSearchToastTest.hasToastMsg ||
            !foodSearchToastTest.hasTouchManipulation ||
            !foodSearchToastTest.dismissedOnTap ||
            !foodSearchToastTest.activeToastsCount) {
            throw new Error('Test 55: Food Search Tap & Auto-Dismiss Toast Engine verification failed: ' + JSON.stringify(foodSearchToastTest));
        }

        // Test 56: Fitness Pet Companion (3 Species, 5 Stages Evolution & Mystery Silhouette Engine)
        console.log('--- Test 56: Fitness Pet Companion & Evolution Engine ---');
        const petCompanionTest = await evalJs(`(() => {
            const hasWidget = !!document.getElementById('card_pet_companion');
            const hasStarterModal = !!document.getElementById('petStarterModal');
            const hasCodexModal = !!document.getElementById('petCodexModal');

            // 1. Verify PET_DATA structure
            const hasData = !!(window.PET_DATA && window.PET_DATA.blaze && window.PET_DATA.titan && window.PET_DATA.zen);
            const blazeStages = window.PET_DATA?.blaze?.stages?.length === 5;
            const titanStages = window.PET_DATA?.titan?.stages?.length === 5;
            const zenStages = window.PET_DATA?.zen?.stages?.length === 5;
            const hasNicknames = window.PET_DATA?.blaze?.nickname === 'Sparky' &&
                                window.PET_DATA?.titan?.nickname === 'Rocky' &&
                                window.PET_DATA?.zen?.nickname === 'Dewy';

            // 2. Test Starter Selection Modal
            window.openPetStarterModal();
            const starterModalEl = document.getElementById('petStarterModal');
            const starterModalOpen = !starterModalEl.classList.contains('hidden') && starterModalEl.classList.contains('modal-open');

            // 3. Select Sparky (Blaze)
            window.selectStarterPet('blaze');
            const starterModalClosed = document.getElementById('petStarterModal').classList.contains('hidden') && !document.getElementById('petStarterModal').classList.contains('modal-open');
            const isBlazeSelected = window.state.pet.selectedPetId === 'blaze';

            // 4. Check Widget Rendered with Sparky Egg
            const widgetGif = document.getElementById('petWidgetGif');
            const hasEggGif = !!widgetGif && widgetGif.src.includes('1_Ember%20Egg_Blaze.gif');

            // 5. Test Tap Interaction
            const quoteBefore = document.getElementById('petWidgetQuote')?.textContent;
            window.interactWithPet();
            const quoteAfter = document.getElementById('petWidgetQuote')?.textContent;

            // 6. Test Pet Codex & Silhouette Mystery Card
            window.openPetCodexModal();
            const codexModalEl = document.getElementById('petCodexModal');
            const codexModalOpen = !codexModalEl.classList.contains('hidden') && codexModalEl.classList.contains('modal-open');
            const hasSilhouette = !!document.querySelector('#petCodexModalContent img[style*="filter: brightness(0)"]');
            window.closePetCodexModal();
            const codexModalClosed = document.getElementById('petCodexModal').classList.contains('hidden') && !document.getElementById('petCodexModal').classList.contains('modal-open');

            // 7. Test Evolution Progression (Stage 3: Day 7, Stage 5: Day 60)
            window.state.pet.activeDays = 7;
            window.renderPetCompanionWidget();
            const gifStage3 = document.getElementById('petWidgetGif')?.src.includes('3_Blazerunner');

            window.state.pet.activeDays = 60;
            window.renderPetCompanionWidget();
            const gifStage5 = document.getElementById('petWidgetGif')?.src.includes('5_Solareon');

            // 8. Test Admin Pet Sandbox (Instant Pet Switch, Stage Jump & 1-Click Genuine State Restore)
            window._forceAdminPetSandbox = true;
            window.state.pet.selectedPetId = 'blaze';
            window.state.pet.activeDays = 5;
            window.state.pet.stage = 2;
            const sandboxInactiveInitially = !window.isAdminPetSandboxActive();

            // Admin switches to Titan
            window.adminSetTestPet('titan');
            const sandboxSwitchedToTitan = window.state.pet.selectedPetId === 'titan';
            const sandboxActiveAfterAction = window.isAdminPetSandboxActive();

            // Admin stage jump to Legendary (Stage 5)
            window.adminSetTestPet('titan', 5);
            const sandboxStageJumped = window.state.pet.activeDays === 60 && window.calculateStageIndex(window.state.pet.activeDays) === 4;

            // Admin restores genuine pet state
            window.adminRestoreRealPet();
            const genuinePetRestored = window.state.pet.selectedPetId === 'blaze' &&
                                       window.state.pet.activeDays === 5;
            const sandboxInactiveAfterRestore = !window.isAdminPetSandboxActive();
            delete window._forceAdminPetSandbox;

            // 9. Test TCG Collectible Card Frames & Mythic Foil Effects (v5.9.33)
            window.openPetCardViewer('pets/Blaze/Card/1_Ember Egg_Blaze_Card.jpg', 'Sparky - Ember Egg', 'ไข่ปริศนา (Stage 1)', 'Egg desc', 1, 'blaze');
            const viewerEl = document.getElementById('petCardViewerModal');
            const viewerIsOpen = viewerEl && !viewerEl.classList.contains('hidden');
            const hasCommonFrame = !!viewerEl?.querySelector('.tcg-corner-ornament');
            const hasCommonRarity = viewerEl?.textContent.includes('COMMON');

            // Open Stage 5 Mythic Legendary Card
            window.openPetCardViewer('pets/Blaze/Card/5_Solareon Phoenix_ Blaze_Card.jpg', 'Sparky - Solareon Phoenix', 'ร่างตำนาน (Stage 5)', 'Mythic desc', 5, 'blaze');
            const hasLegendaryFoil = !!viewerEl?.querySelector('.tcg-holo-rainbow');
            const hasLegendaryRarity = viewerEl?.textContent.includes('MYTHIC LEGENDARY');
            window.closePetCardViewer();
            const viewerIsClosed = viewerEl?.classList.contains('hidden');

            // 10. Test Pet State Persistence across Stale Cloud Sync & Reloads
            window.selectStarterPet('blaze');
            const selectedBeforeSync = window.state.pet.selectedPetId === 'blaze';
            // Simulate incoming stale cloud state where pet selection was null
            window.applyCloudState({
                pet: {
                    selectedPetId: null,
                    activeDays: 1,
                    activeDates: [new Date().toISOString().split('T')[0]]
                }
            }, false);
            // Must preserve user's local selection
            const petPersistedAfterNullCloud = window.state.pet.selectedPetId === 'blaze';

            // Test Zero-Flicker fast path recovery:
            // Temporarily clear window.state.pet.selectedPetId to simulate cold boot before cloud sync
            window.state.pet.selectedPetId = null;
            localStorage.setItem('novafit_selected_pet', 'blaze');
            window.renderPetCompanionWidget();
            const widgetHtmlAfterColdBoot = document.getElementById('card_pet_companion')?.innerHTML || '';
            const noStarterFlashOnBoot = !widgetHtmlAfterColdBoot.includes('ฟักไข่เลือกคู่หู') && !!document.getElementById('petWidgetGif');
            const recoveredPetId = window.state.pet.selectedPetId === 'blaze';

            return {
                hasWidget,
                hasStarterModal,
                hasCodexModal,
                hasData,
                blazeStages,
                titanStages,
                zenStages,
                hasNicknames,
                starterModalOpen,
                starterModalClosed,
                isBlazeSelected,
                hasEggGif,
                interactOk: quoteBefore !== quoteAfter,
                codexModalOpen,
                hasSilhouette,
                codexModalClosed,
                gifStage3,
                gifStage5,
                sandboxInactiveInitially,
                sandboxSwitchedToTitan,
                sandboxActiveAfterAction,
                sandboxStageJumped,
                genuinePetRestored,
                sandboxInactiveAfterRestore,
                viewerIsOpen,
                hasCommonFrame,
                hasCommonRarity,
                hasLegendaryFoil,
                hasLegendaryRarity,
                viewerIsClosed,
                selectedBeforeSync,
                petPersistedAfterNullCloud,
                noStarterFlashOnBoot,
                recoveredPetId
            };
        })()`);
        console.log('Fitness Pet Companion & Evolution Engine verified:', petCompanionTest);
        if (!petCompanionTest.hasWidget ||
            !petCompanionTest.hasStarterModal ||
            !petCompanionTest.hasCodexModal ||
            !petCompanionTest.hasData ||
            !petCompanionTest.blazeStages ||
            !petCompanionTest.titanStages ||
            !petCompanionTest.zenStages ||
            !petCompanionTest.hasNicknames ||
            !petCompanionTest.starterModalOpen ||
            !petCompanionTest.starterModalClosed ||
            !petCompanionTest.isBlazeSelected ||
            !petCompanionTest.hasEggGif ||
            !petCompanionTest.interactOk ||
            !petCompanionTest.codexModalOpen ||
            !petCompanionTest.hasSilhouette ||
            !petCompanionTest.codexModalClosed ||
            !petCompanionTest.gifStage3 ||
            !petCompanionTest.gifStage5 ||
            !petCompanionTest.sandboxInactiveInitially ||
            !petCompanionTest.sandboxSwitchedToTitan ||
            !petCompanionTest.sandboxActiveAfterAction ||
            !petCompanionTest.sandboxStageJumped ||
            !petCompanionTest.genuinePetRestored ||
            !petCompanionTest.sandboxInactiveAfterRestore ||
            !petCompanionTest.viewerIsOpen ||
            !petCompanionTest.hasCommonFrame ||
            !petCompanionTest.hasCommonRarity ||
            !petCompanionTest.hasLegendaryFoil ||
            !petCompanionTest.hasLegendaryRarity ||
            !petCompanionTest.viewerIsClosed ||
            !petCompanionTest.selectedBeforeSync ||
            !petCompanionTest.petPersistedAfterNullCloud ||
            !petCompanionTest.noStarterFlashOnBoot ||
            !petCompanionTest.recoveredPetId) {
            throw new Error('Test 56: Fitness Pet Companion verification failed: ' + JSON.stringify(petCompanionTest));
        }

        // Test 57: Female Period Tracker Dynamic Mount & Hormonal Cycle Engine (v5.9.34)
        console.log('--- Test 57: Female Period Tracker Dynamic Mount & Hormonal Cycle Engine (v5.9.34) ---');
        const periodTrackerTest = await evalJs(`(() => {
            // 1. Initial State as Male
            setGender('male');
            const cardPeriod = document.getElementById('card_period_tracker');
            const colLeft = document.getElementById('colDesktopLeft');
            const maleCardHidden = !cardPeriod || cardPeriod.classList.contains('hidden') || cardPeriod.parentElement !== colLeft;

            // 2. Switch to Female: Card should dynamically mount and become visible
            setGender('female');
            const femaleCardMounted = !!cardPeriod && cardPeriod.parentElement === colLeft && !cardPeriod.classList.contains('hidden');

            // 3. Cycle Calculation Engine
            const cycleInfoInitial = calculateCycleInfo('2026-11-03');
            const hasCycleEngine = !!cycleInfoInitial && typeof cycleInfoInitial === 'object';

            // 4. Save Period Settings Modal Simulation
            const cycleLenInput = document.getElementById('inputCycleLength');
            const periodDurInput = document.getElementById('inputPeriodDuration');
            const lastStartInput = document.getElementById('inputLastPeriodStart');
            if (cycleLenInput) cycleLenInput.value = '28';
            if (periodDurInput) periodDurInput.value = '5';
            if (lastStartInput) lastStartInput.value = '2026-11-01';
            savePeriodSettings();

            const cycleInfoConfigured = calculateCycleInfo('2026-11-03');
            const isDay3OfCycle = cycleInfoConfigured && cycleInfoConfigured.currentCycleDay === 3;
            const isMenstrualPhase = cycleInfoConfigured && cycleInfoConfigured.phase === 'menstrual';
            const hasNutritionAdvice = cycleInfoConfigured && typeof cycleInfoConfigured.nutritionAdvice === 'string' && cycleInfoConfigured.nutritionAdvice.length > 0;
            const hasWorkoutAdvice = cycleInfoConfigured && typeof cycleInfoConfigured.workoutAdvice === 'string' && cycleInfoConfigured.workoutAdvice.length > 0;

            // 5. Daily Flow & Symptom Logger
            togglePeriodToday();
            const dateStr = state.selectedDate || '2026-11-03';
            const isPeriodMarked = !!state.periodByDate[dateStr]?.isPeriod;

            setPeriodFlow('heavy');
            const flowRecorded = state.periodByDate[dateStr]?.flow === 'heavy';

            togglePeriodSymptom('cramps');
            togglePeriodSymptom('bloating');
            const symptomsRecorded = state.periodByDate[dateStr]?.symptoms?.includes('cramps') && state.periodByDate[dateStr]?.symptoms?.includes('bloating');

            onPeriodNotesInput('รู้สึกปวดเกร็งเล็กน้อย ดื่มน้ำเยอะขึ้น');
            const notesRecorded = state.periodByDate[dateStr]?.notes?.includes('ปวดเกร็ง');

            // 6. Triple-Channel Notifications Verification (v5.9.35)
            // Channel A: Notification Bell
            const notifItemHtml = typeof renderPeriodNotificationItem === 'function' ? renderPeriodNotificationItem() : '';
            const hasBellNotif = typeof getPeriodNotificationForToday === 'function' && typeof renderPeriodNotificationItem === 'function';
            const bellHtmlRendered = typeof notifItemHtml === 'string' && notifItemHtml.length > 0;

            // Channel B: Web Push
            const hasPushFn = typeof checkAndDispatchPeriodPushNotification === 'function';
            const hasTestPushFn = typeof testPeriodWebPush === 'function';

            // Channel C: Mascot MeowNova Empathy Speech
            const mascotMood = typeof evaluateNovaMood === 'function' ? evaluateNovaMood() : null;
            const hasMascotEmpathy = mascotMood && typeof mascotMood.text === 'string' && (mascotMood.text.includes('ประจำเดือน') || mascotMood.text.includes('บวมน้ำ') || mascotMood.text.includes('ฮอร์โมน') || mascotMood.text.includes('น้ำอุ่น'));

            // 7. Switch back to Male: Card should disappear immediately from column
            setGender('male');
            const maleCardHiddenAfter = !cardPeriod || cardPeriod.classList.contains('hidden') || cardPeriod.parentElement !== colLeft;

            return {
                maleCardHidden,
                femaleCardMounted,
                hasCycleEngine,
                isDay3OfCycle,
                isMenstrualPhase,
                hasNutritionAdvice,
                hasWorkoutAdvice,
                isPeriodMarked,
                flowRecorded,
                symptomsRecorded,
                notesRecorded,
                hasBellNotif,
                bellHtmlRendered,
                hasPushFn,
                hasTestPushFn,
                hasMascotEmpathy,
                maleCardHiddenAfter
            };
        })()`);
        console.log('Period Tracker Engine verified:', periodTrackerTest);
        if (!periodTrackerTest.maleCardHidden ||
            !periodTrackerTest.femaleCardMounted ||
            !periodTrackerTest.hasCycleEngine ||
            !periodTrackerTest.isDay3OfCycle ||
            !periodTrackerTest.isMenstrualPhase ||
            !periodTrackerTest.hasNutritionAdvice ||
            !periodTrackerTest.hasWorkoutAdvice ||
            !periodTrackerTest.isPeriodMarked ||
            !periodTrackerTest.flowRecorded ||
            !periodTrackerTest.symptomsRecorded ||
            !periodTrackerTest.notesRecorded ||
            !periodTrackerTest.hasBellNotif ||
            !periodTrackerTest.bellHtmlRendered ||
            !periodTrackerTest.hasPushFn ||
            !periodTrackerTest.hasTestPushFn ||
            !periodTrackerTest.hasMascotEmpathy ||
            !periodTrackerTest.maleCardHiddenAfter) {
            throw new Error('Test 57: Female Period Tracker Engine verification failed: ' + JSON.stringify(periodTrackerTest));
        }

        // Test 58: Asian BMI Health Classification & Healthy Weight Range Engine (v5.9.36)
        console.log('--- Test 58: Asian BMI Health Classification & Healthy Weight Range Engine (v5.9.36) ---');
        const bmiEngineTest = await evalJs(`(() => {
            const hasBmiFn = typeof window.getBmiDetails === 'function';
            if (!hasBmiFn) return { hasBmiFn: false };

            const under = window.getBmiDetails(45, 170);
            const normal = window.getBmiDetails(60, 170);
            const over = window.getBmiDetails(70, 170);
            const obese1 = window.getBmiDetails(80, 170);
            const obese2 = window.getBmiDetails(95, 170);

            // Check DOM rendering
            const badgeEl = document.getElementById('bmiBadge');
            const catEl = document.getElementById('bmiCategoryText');
            const idealEl = document.getElementById('bmiIdealWeightText');
            const hasDomBanner = !!catEl && !!idealEl && !!badgeEl;

            return {
                hasBmiFn: true,
                underCheck: under.shortStatus === 'ผอมกว่าเกณฑ์' && under.bmi === '15.6',
                normalCheck: normal.shortStatus === 'สมส่วนสมดุล' && normal.bmi === '20.8',
                overCheck: over.shortStatus === 'เริ่มท้วม' && over.bmi === '24.2',
                obese1Check: obese1.shortStatus === 'อ้วนระดับ 1' && obese1.bmi === '27.7',
                obese2Check: obese2.shortStatus === 'อ้วนระดับ 2' && obese2.bmi === '32.9',
                idealRangeCheck: normal.minIdealWeight === 53.5 && normal.maxIdealWeight === 66.2,
                hasDomBanner,
                badgeText: badgeEl ? badgeEl.textContent : '',
                bannerText: catEl ? catEl.textContent : ''
            };
        })()`);
        console.log('BMI Health Engine verified:', bmiEngineTest);
        if (!bmiEngineTest.hasBmiFn ||
            !bmiEngineTest.underCheck ||
            !bmiEngineTest.normalCheck ||
            !bmiEngineTest.overCheck ||
            !bmiEngineTest.obese1Check ||
            !bmiEngineTest.obese2Check ||
            !bmiEngineTest.idealRangeCheck ||
            !bmiEngineTest.hasDomBanner) {
            throw new Error('Test 58: BMI Health Engine verification failed: ' + JSON.stringify(bmiEngineTest));
        }

        // Test 59: Health-First Hero, 7-Day Date Strip & Native Mobile Multi-Tab Nav + Quick Log Sheet
        console.log('--- Test 59: Health-First Hero, 7-Day Date Strip & Mobile Bottom Nav ---');
        const healthNavTest = await evalJs(`(() => {
            const stripBtns = Array.from(document.querySelectorAll('#nfWeekDateStrip button'));
            const has7Days = stripBtns.length === 7;
            const prevBtn = stripBtns[0];
            const prevIso = prevBtn ? prevBtn.getAttribute('data-date-iso') : '';
            if (prevBtn) prevBtn.click();
            const switchedOk = prevIso !== '' && state.selectedDate === prevIso;
            goToToday();

            const heroEl = document.getElementById('nfRemainingHero');
            const remValText = (document.getElementById('nfRemCalValue')?.textContent || '').trim();
            const hasHero = !!heroEl && remValText.length > 0;
            const hasQuickStrip = !!document.getElementById('nfTodayQuickStrip');

            // Verify Step 2 Native Multi-Tab Filtering on Mobile
            navigateHealthTab('today');
            const todayOk =
                !document.getElementById('card_target').classList.contains('nf-tab-hidden') &&
                !document.getElementById('card_meals').classList.contains('nf-tab-hidden') &&
                document.getElementById('card_food_search').classList.contains('nf-tab-hidden') &&
                document.getElementById('card_analytics').classList.contains('nf-tab-hidden') &&
                document.getElementById('card_pet_companion').classList.contains('nf-tab-hidden');

            navigateHealthTab('food');
            const foodTabOk =
                !document.getElementById('card_food_search').classList.contains('nf-tab-hidden') &&
                document.getElementById('card_target').classList.contains('nf-tab-hidden');

            navigateHealthTab('health');
            const healthTabOk =
                !document.getElementById('card_analytics').classList.contains('nf-tab-hidden') &&
                !document.getElementById('card_workout').classList.contains('nf-tab-hidden') &&
                !document.getElementById('card_water').classList.contains('nf-tab-hidden') &&
                document.getElementById('card_food_search').classList.contains('nf-tab-hidden');

            navigateHealthTab('companion');
            const companionTabOk =
                !document.getElementById('card_pet_companion').classList.contains('nf-tab-hidden') &&
                !document.getElementById('card_recommendations').classList.contains('nf-tab-hidden') &&
                !document.getElementById('nfCompanionQuickLinks').classList.contains('nf-tab-hidden') &&
                document.getElementById('card_date_bar').classList.contains('nf-tab-hidden');

            navigateHealthTab('today');

            const navBtns = document.querySelectorAll('#nfBottomNav button').length;
            openQuickLogSheet();
            const sheet = document.getElementById('nfQuickLogSheet');
            const sheetOpen = !!sheet && !sheet.classList.contains('hidden') && sheet.classList.contains('modal-open');

            const waterBefore = state.waterByDate[state.selectedDate] || 0;
            quickAddWaterFromSheet();
            const waterAfter = state.waterByDate[state.selectedDate] || 0;
            const sheetWaterText = (document.getElementById('nfSheetWaterCount')?.textContent || '').trim();
            const quickWaterText = (document.getElementById('nfQuickWaterVal')?.textContent || '').trim();

            closeQuickLogSheet();
            const sheetClosing = !!sheet && !sheet.classList.contains('modal-open');
            const noHorizontalOverflow = document.documentElement.scrollWidth <= document.documentElement.clientWidth;

            return {
                has7Days,
                switchedOk,
                hasHero,
                hasQuickStrip,
                remValText,
                todayOk,
                foodTabOk,
                healthTabOk,
                companionTabOk,
                navBtns,
                sheetOpen,
                waterIncremented: waterAfter === waterBefore + 1,
                sheetWaterText,
                quickWaterText,
                sheetClosing,
                noHorizontalOverflow
            };
        })()`);
        console.log('Health-First Hero & Bottom Nav verified:', healthNavTest);
        if (!healthNavTest.has7Days ||
            !healthNavTest.switchedOk ||
            !healthNavTest.hasHero ||
            !healthNavTest.hasQuickStrip ||
            !healthNavTest.todayOk ||
            !healthNavTest.foodTabOk ||
            !healthNavTest.healthTabOk ||
            !healthNavTest.companionTabOk ||
            healthNavTest.navBtns !== 5 ||
            !healthNavTest.sheetOpen ||
            !healthNavTest.waterIncremented ||
            !healthNavTest.sheetClosing ||
            !healthNavTest.noHorizontalOverflow) {
            throw new Error('Test 59: Health-First Hero & Bottom Nav verification failed: ' + JSON.stringify(healthNavTest));
        }

        // Test 60: Step 3 Health Depth (7-Day Weight Trend, Daily Check-in & WHO Sugar/Sodium Guardrail)
        console.log('--- Test 60: Step 3 Health Depth (Weight Trend, Check-in & Guardrails) ---');
        const step3Test = await evalJs(`(() => {
            const today = getTodayStr();
            const addDays = (iso, delta) => {
                const d = new Date(iso + 'T00:00:00');
                d.setDate(d.getDate() + delta);
                const y = d.getFullYear();
                const m = String(d.getMonth() + 1).padStart(2, '0');
                const day = String(d.getDate()).padStart(2, '0');
                return y + '-' + m + '-' + day;
            };

            const origWeights = Object.assign({}, state.weightsByDate || {});
            const origLogs = (state.logsByDate && state.logsByDate[today]) ? state.logsByDate[today].slice() : [];
            const origCheckIn = state.checkInByDate ? Object.assign({}, state.checkInByDate) : {};

            // 1. Test 7-day moving average weight trend
            state.weightsByDate = Object.assign({}, origWeights, {
                [addDays(today, -10)]: 71.2,
                [addDays(today, -8)]: 70.8,
                [addDays(today, -3)]: 70.4,
                [today]: 70.0
            });
            state.selectedDate = today;
            renderAll();
            const trend = window.computeWeightTrend7d(today);
            const trendCardText = document.getElementById('nfWeightTrendCard')?.textContent || '';

            // 2. Test 1-tap sleep/energy check-in & score
            window.setDailyHealthCheckIn('sleep', 'low');
            window.setDailyHealthCheckIn('energy', 'normal');
            const savedCheckIn = state.checkInByDate && state.checkInByDate[today];
            const adviceText = document.getElementById('nfCheckInAdviceText')?.textContent || '';
            const scoreText = document.getElementById('nfDailyHealthScoreBadge')?.textContent || '';

            // 3. Test WHO sugar & sodium guardrail
            if (!state.logsByDate[today]) state.logsByDate[today] = [];
            state.logsByDate[today].push({
                id: 'test_guardrail_1',
                name: 'ชาเขียวทดสอบ',
                cal: 120, p: 1, c: 20, f: 0,
                sugar: 18, sodium: 1200,
                meal: 'snack', portion: 1
            });
            renderAll();
            const guardrailRow = document.getElementById('nfHealthGuardrailRow');
            const guardrailVisible = !!guardrailRow && !guardrailRow.classList.contains('hidden');
            const sugarText = document.getElementById('nfGuardrailSugar')?.textContent || '';
            const sodiumText = document.getElementById('nfGuardrailSodium')?.textContent || '';

            // Restore test fixtures cleanly
            state.weightsByDate = origWeights;
            state.logsByDate[today] = origLogs;
            state.checkInByDate = origCheckIn;
            renderAll();

            return {
                trendOk: trend.currentAvg === 70.2 && trend.prevAvg === 71 && trend.deltaKg === -0.8,
                trendCardHasAvg: trendCardText.includes('70.2'),
                checkInOk: savedCheckIn && savedCheckIn.sleep === 'low' && savedCheckIn.energy === 'normal',
                adviceOk: adviceText.includes('6 ชม.'),
                scoreOk: scoreText.includes('สมดุลสุขภาพ'),
                guardrailVisible,
                sugarOk: sugarText.includes('18'),
                sodiumOk: sodiumText.includes('1,200')
            };
        })()`);
        console.log('Step 3 Health Depth verified:', step3Test);
        if (!step3Test.trendOk ||
            !step3Test.trendCardHasAvg ||
            !step3Test.checkInOk ||
            !step3Test.adviceOk ||
            !step3Test.scoreOk ||
            !step3Test.guardrailVisible ||
            !step3Test.sugarOk ||
            !step3Test.sodiumOk) {
            throw new Error('Test 60: Step 3 Health Depth verification failed: ' + JSON.stringify(step3Test));
        }

        // Test 61: v5.9.41 Option A — Full WHO Sugar & Sodium Tracking
        console.log('--- Test 61: v5.9.41 Full WHO Sugar & Sodium Tracking ---');
        const sugarSodiumTest = await evalJs(`(() => {
            const today = getTodayStr();
            const origLogs = (state.logsByDate && state.logsByDate[today]) ? state.logsByDate[today].slice() : [];
            const origCustom = Array.isArray(state.customPresets) ? state.customPresets.slice() : [];

            // 1. Guardrail relocated inside #card_target, NOT inside #nfDailyCheckInBar, and visible at 0
            const guardrailRow = document.getElementById('nfHealthGuardrailRow');
            const cardTarget = document.getElementById('card_target');
            const checkInBar = document.getElementById('nfDailyCheckInBar');
            const barSugar = document.getElementById('barSugar');
            const barSodium = document.getElementById('barSodium');
            const tipEl = document.getElementById('nfGuardrailTip');

            state.logsByDate[today] = [];
            renderAll();
            const inCardTarget = !!guardrailRow && !!cardTarget && cardTarget.contains(guardrailRow);
            const notInCheckIn = !!guardrailRow && !!checkInBar && !checkInBar.contains(guardrailRow);
            const visibleAtZero = !!guardrailRow && !guardrailRow.classList.contains('hidden');
            const zeroSugarText = document.getElementById('nfGuardrailSugar')?.textContent || '';
            const zeroSodiumText = document.getElementById('nfGuardrailSodium')?.textContent || '';

            // 2. Every static food item in FOOD_DATABASE.categories has numeric sugar >= 0 and sodium >= 0
            let totalDbFoods = 0;
            let validMicroFoods = 0;
            (window.FOOD_DATABASE?.categories || []).forEach(cat => {
                (cat.foods || []).forEach(f => {
                    if (f._isCentralAdminFood) return;
                    totalDbFoods++;
                    if (typeof f.sugar === 'number' && Number.isFinite(f.sugar) && f.sugar >= 0 &&
                        typeof f.sodium === 'number' && Number.isFinite(f.sodium) && f.sodium >= 0) {
                        validMicroFoods++;
                    }
                });
            });

            // 3. Adding food with sugar/sodium updates meal tag, progress bar & portion scaling
            window._lastAddFoodTime = 0;
            addFoodItem('ส้มตำไทยทดสอบ', 3, 35, 2, 180, 'lunch', 1, { sugar: 14, sodium: 1150 });
            renderAll(); // flush rAF render synchronously for assertion
            const added = state.logsByDate[today][state.logsByDate[today].length - 1];
            const mealListHtml = document.getElementById('mealListContainer')?.textContent || '';
            const sugarBarMidWidth = barSugar?.style.width || '0%';
            const sodiumBarMidWidth = barSodium?.style.width || '0%';

            updateMealItemPortion(added.id, 1); // 1x -> 2x
            const scaledSugar = added.sugar;
            const scaledSodium = added.sodium;
            const overSugarClass = document.getElementById('nfGuardrailSugar')?.className || '';
            const overBarSugarClass = barSugar?.className || '';
            const overTipText = tipEl?.textContent || '';

            // 4. Custom food optional inputs exist and persist
            const inSugar = document.getElementById('inFoodSugar');
            const inSodium = document.getElementById('inFoodSodium');
            const hasCustomMicroInputs = !!inSugar && !!inSodium;

            // 5. AI Voice Demo analysis includes sugar & sodium, scales with setAiVoiceItemPortion, and saves to logsByDate
            const aiDemo = typeof simulateDemoVoiceTextAnalysis === 'function'
                ? simulateDemoVoiceTextAnalysis('ข้าวมันไก่ไม่หนัง 1 จาน กับ ส้มตำ 1 จาน')
                : null;
            let voiceDemoOk = false;
            let voiceScaleOk = false;
            let voiceSaveOk = false;
            if (aiDemo && Array.isArray(aiDemo.items) && aiDemo.items.length >= 2) {
                voiceDemoOk = aiDemo.totalSugar > 0 && aiDemo.totalSodium > 0 &&
                    aiDemo.items.every(it => typeof it.sugar === 'number' && typeof it.sodium === 'number');
                renderAiVoiceResultView(aiDemo, true, false);
                const firstOrigSugar = Number(aiDemo.items[0].sugar) || 0;
                const firstOrigSodium = Number(aiDemo.items[0].sodium) || 0;
                setAiVoiceItemPortion(0, 2);
                voiceScaleOk = aiDemo.items[0].sugar === Math.round(firstOrigSugar * 2 * 10) / 10 &&
                    aiDemo.items[0].sodium === Math.round(firstOrigSodium * 2);
                const preLen = state.logsByDate[today].length;
                saveAiVoiceAnalyzedMeals();
                const voiceSavedItems = state.logsByDate[today].slice(preLen);
                voiceSaveOk = voiceSavedItems.length >= 2 &&
                    voiceSavedItems.every(x => typeof x.sugar === 'number' && typeof x.sodium === 'number');
            }

            // 6. Editable AI photo micro inputs exist
            const aiResSugarEl = document.getElementById('aiResSugar');
            const aiResSodiumEl = document.getElementById('aiResSodium');
            const aiResInputsEditable = !!aiResSugarEl && aiResSugarEl.tagName === 'INPUT' &&
                !!aiResSodiumEl && aiResSodiumEl.tagName === 'INPUT';

            // 7. Mobile horizontal overflow check
            const noHorizontalOverflow = document.documentElement.scrollWidth <= document.documentElement.clientWidth;

            // Restore clean state
            state.logsByDate[today] = origLogs;
            state.customPresets = origCustom;
            renderAll();

            return {
                inCardTarget,
                notInCheckIn,
                visibleAtZero,
                zeroSugarText,
                zeroSodiumText,
                totalDbFoods,
                validMicroFoods,
                allDbFoodsValid: totalDbFoods === 277 && validMicroFoods === totalDbFoods,
                mealTagVisible: mealListHtml.includes('น้ำตาล 14g') && mealListHtml.includes('โซเดียม 1,150mg'),
                sugarBarMidWidth,
                sodiumBarMidWidth,
                midBarsOk: sugarBarMidWidth === '58%' && sodiumBarMidWidth === '57%',
                scaledOk: scaledSugar === 28 && scaledSodium === 2300,
                overWarningOk: overSugarClass.includes('rose') && overBarSugarClass.includes('rose') && overTipText.includes('เกินเกณฑ์'),
                hasCustomMicroInputs,
                voiceDemoOk,
                voiceScaleOk,
                voiceSaveOk,
                aiResInputsEditable,
                noHorizontalOverflow
            };
        })()`);
        console.log('Full WHO Sugar & Sodium Tracking verified:', sugarSodiumTest);
        if (!sugarSodiumTest.inCardTarget ||
            !sugarSodiumTest.notInCheckIn ||
            !sugarSodiumTest.visibleAtZero ||
            !sugarSodiumTest.zeroSugarText.includes('0 / 24g') ||
            !sugarSodiumTest.zeroSodiumText.includes('0 / 2,000mg') ||
            !sugarSodiumTest.allDbFoodsValid ||
            !sugarSodiumTest.mealTagVisible ||
            !sugarSodiumTest.midBarsOk ||
            !sugarSodiumTest.scaledOk ||
            !sugarSodiumTest.overWarningOk ||
            !sugarSodiumTest.hasCustomMicroInputs ||
            !sugarSodiumTest.voiceDemoOk ||
            !sugarSodiumTest.voiceScaleOk ||
            !sugarSodiumTest.voiceSaveOk ||
            !sugarSodiumTest.aiResInputsEditable ||
            !sugarSodiumTest.noHorizontalOverflow) {
            throw new Error('Test 61: Full WHO Sugar & Sodium Tracking failed: ' + JSON.stringify(sugarSodiumTest));
        }

        // Test 62: v5.9.42 Cloud Sync Data-Loss Prevention, Undefined Sanitizer & Merge Integrity
        console.log('--- Test 62: v5.9.42 Cloud Sync Hardening & Data-Loss Prevention ---');
        const firebaseSyncSrc = fs.readFileSync(path.join(PUBLIC_DIR, 'firebase-sync.js'), 'utf8');
        const saveProfileCount = (firebaseSyncSrc.match(/window\.saveProfileConfiguredToCloud\s*=/g) || []).length;
        const tourFnMatch = firebaseSyncSrc.match(/window\.saveTourSeenToCloud\s*=\s*async[\s\S]*?\n\};/);
        const profileFnMatch = firebaseSyncSrc.match(/window\.saveProfileConfiguredToCloud\s*=\s*async[\s\S]*?\n\};/);
        const staticSyncGuards = {
            singleSaveProfileDef: saveProfileCount === 1,
            tourSetsLastUpdatedBy: !!(tourFnMatch && tourFnMatch[0].includes('lastUpdatedBy: mySessionId') && tourFnMatch[0].includes('lastUpdatedByDevice: myDeviceId')),
            profileSetsLastUpdatedBy: !!(profileFnMatch && profileFnMatch[0].includes('lastUpdatedBy: mySessionId') && profileFnMatch[0].includes('lastUpdatedByDevice: myDeviceId')),
            hasIgnoreUndefinedProps: firebaseSyncSrc.includes('ignoreUndefinedProperties: true'),
            hasSanitizeFn: firebaseSyncSrc.includes('function sanitizeForFirestore(') && firebaseSyncSrc.includes('state: sanitizeForFirestore('),
            hasStateRevisionGuard: firebaseSyncSrc.includes('stateUpdatedAt:') && firebaseSyncSrc.includes('stateUpdatedBy:') && firebaseSyncSrc.includes('lastAppliedStateSignature'),
            hasPostMergeFlush: firebaseSyncSrc.includes('mergeResult.localHadExtraData') && firebaseSyncSrc.includes('window.triggerCloudSync(false, true)')
        };

        const syncHardeningTest = await evalJs(`(() => {
            const origStateSnapshot = JSON.parse(JSON.stringify(state));
            const origRecents = localStorage.getItem('novafit_recent_photos');
            const origAlerts = window.alert;
            window.alert = () => {};

            try {
                const today = getTodayStr();
                const inSugar = document.getElementById('aiResSugar');
                const inSodium = document.getElementById('aiResSodium');

                // 1A. saveAiAnalyzedMeal with empty sugar/sodium inputs & undefined source -> ZERO undefined keys
                state.logsByDate[today] = [];
                renderAiAnalysisResult({ foodName: 'ทดสอบรูปไม่มีไมโคร', cal: 310, p: 21, c: 32, f: 11, servingSize: '1 จาน' }, true);
                if (inSugar) inSugar.value = '';
                if (inSodium) inSodium.value = '';
                saveAiAnalyzedMeal();
                const itemNoMicro = state.logsByDate[today][state.logsByDate[today].length - 1];
                const noUndefinedKeys1 = !!itemNoMicro && Object.values(itemNoMicro).every(v => v !== undefined);
                const omittedMicroKeys = !!itemNoMicro && !('sugar' in itemNoMicro) && !('sodium' in itemNoMicro) && !('baseSugar' in itemNoMicro) && !('baseSodium' in itemNoMicro);

                // 1B. saveAiAnalyzedMeal with finite numeric inputs -> saves finite sugar/sodium
                renderAiAnalysisResult({ foodName: 'ทดสอบรูปมีไมโคร', cal: 400, p: 25, c: 40, f: 12, servingSize: '1 จาน' }, true);
                if (inSugar) inSugar.value = '6.5';
                if (inSodium) inSodium.value = '420';
                saveAiAnalyzedMeal();
                const itemWithMicro = state.logsByDate[today][state.logsByDate[today].length - 1];
                const savedFiniteMicro = !!itemWithMicro &&
                    itemWithMicro.sugar === 6.5 && itemWithMicro.baseSugar === 6.5 &&
                    itemWithMicro.sodium === 420 && itemWithMicro.baseSodium === 420 &&
                    Object.values(itemWithMicro).every(v => v !== undefined);

                // 2. sanitizeForFirestore check (when module is loaded)
                let sanitizeOk = true;
                if (typeof window.sanitizeForFirestore === 'function') {
                    const cleaned = window.sanitizeForFirestore({
                        a: 1,
                        b: undefined,
                        c: NaN,
                        d: Infinity,
                        fn: () => {},
                        nested: { x: 'ok', y: undefined, arr: [1, undefined, NaN, { z: undefined, ok: true }] }
                    });
                    sanitizeOk = cleaned.a === 1 && !('b' in cleaned) && cleaned.c === 0 && cleaned.d === 0 &&
                        !('fn' in cleaned) && cleaned.nested.x === 'ok' && !('y' in cleaned.nested) &&
                        cleaned.nested.arr.length === 3 && cleaned.nested.arr[0] === 1 && cleaned.nested.arr[1] === 0 &&
                        cleaned.nested.arr[2].ok === true && !('z' in cleaned.nested.arr[2]);
                }

                // 3. applyCloudState bidirectional non-destructive merge & localHadExtraData flag + no ReferenceError without pet
                const localOnlyDate = '2026-12-28';
                state.logsByDate = {
                    [localOnlyDate]: [{ id: 'local_1', name: 'ข้าวขาหมูทดสอบ', cal: 690, p: 32, c: 65, f: 35, meal: 'lunch', portion: 1, baseCal: 690, baseP: 32, baseC: 65, baseF: 35, time: '12:48' }]
                };
                state.checkInByDate = { [localOnlyDate]: { sleep: 'optimal', energy: 'high' } };
                state.periodByDate = { [localOnlyDate]: { isPeriod: true, flow: 'light' } };
                state.periodTracker = { cycleLength: 28, periodDuration: 5, lastPeriodStart: '2026-12-02', notificationsEnabled: true };
                state.customPresets = [{ name: 'สูตรลับทดสอบ', calories: 250, protein: 20, carbs: 25, fat: 8 }];
                state.streakFreeze = { month: today.slice(0, 7), shieldsRemaining: 2, maxShields: 2, frozenDates: ['2026-12-20'] };
                delete state.pet;

                const cloudWithoutLocalExtras = {
                    logsByDate: { '2026-12-27': [{ id: 'cloud_1', name: 'สลัดอกไก่', cal: 300, p: 30, c: 15, f: 10, meal: 'lunch', portion: 1, baseCal: 300, baseP: 30, baseC: 15, baseF: 10, time: '12:00' }] },
                    checkInByDate: {},
                    periodByDate: {},
                    periodTracker: { cycleLength: 28, periodDuration: 5, lastPeriodStart: '', notificationsEnabled: true },
                    customPresets: [],
                    streakFreeze: { month: today.slice(0, 7), shieldsRemaining: 1, maxShields: 2, frozenDates: ['2026-12-21'] },
                    profile: origStateSnapshot.profile
                };

                const res1 = window.applyCloudState(cloudWithoutLocalExtras, true);
                const preservedExtras = !!(
                    res1 && res1.localHadExtraData === true &&
                    Array.isArray(state.logsByDate[localOnlyDate]) && state.logsByDate[localOnlyDate].length === 1 &&
                    Array.isArray(state.logsByDate['2026-12-27']) && state.logsByDate['2026-12-27'].length === 1 &&
                    state.checkInByDate[localOnlyDate]?.sleep === 'optimal' &&
                    state.periodByDate[localOnlyDate]?.isPeriod === true &&
                    state.periodTracker?.lastPeriodStart === '2026-12-02' &&
                    state.customPresets.some(p => p.name === 'สูตรลับทดสอบ') &&
                    state.streakFreeze.frozenDates.includes('2026-12-20') &&
                    state.streakFreeze.frozenDates.includes('2026-12-21')
                );

                // Calling again with exact matching cloud state should report localHadExtraData === false
                const matchingCloud = JSON.parse(JSON.stringify(state));
                const res2 = window.applyCloudState(matchingCloud, true);
                const noExtraWhenMatched = !!(res2 && res2.localHadExtraData === false);

                // 4. submitQuickAddMeal creates standardized item with id, time, base* and zero undefined values
                state.logsByDate[today] = [];
                document.getElementById('inQuickName').value = 'ควิกแอดทดสอบ';
                document.getElementById('inQuickCal').value = '250';
                document.getElementById('inQuickP').value = '20';
                document.getElementById('inQuickC').value = '25';
                document.getElementById('inQuickF').value = '8';
                submitQuickAddMeal();
                const qaItem = state.logsByDate[today][state.logsByDate[today].length - 1];
                const quickAddOk = !!qaItem && !!qaItem.id && !!qaItem.time &&
                    qaItem.baseCal === 250 && qaItem.baseP === 20 && qaItem.baseC === 25 && qaItem.baseF === 8 &&
                    Object.values(qaItem).every(v => v !== undefined);

                return {
                    noUndefinedKeys1,
                    omittedMicroKeys,
                    savedFiniteMicro,
                    sanitizeOk,
                    hasSanitizeLoaded: typeof window.sanitizeForFirestore === 'function',
                    preservedExtras,
                    noExtraWhenMatched,
                    quickAddOk
                };
            } finally {
                window.alert = origAlerts;
                if (origRecents === null) localStorage.removeItem('novafit_recent_photos');
                else localStorage.setItem('novafit_recent_photos', origRecents);
                Object.keys(state).forEach(k => delete state[k]);
                Object.assign(state, origStateSnapshot);
                window.state = state;
                localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
                renderAll();
            }
        })()`);
        console.log('Cloud sync hardening verified:', { staticSyncGuards, syncHardeningTest });
        if (!Object.values(staticSyncGuards).every(Boolean) ||
            !syncHardeningTest.noUndefinedKeys1 ||
            !syncHardeningTest.omittedMicroKeys ||
            !syncHardeningTest.savedFiniteMicro ||
            !syncHardeningTest.sanitizeOk ||
            !syncHardeningTest.preservedExtras ||
            !syncHardeningTest.noExtraWhenMatched ||
            !syncHardeningTest.quickAddOk) {
            throw new Error('Test 62: Cloud Sync Hardening & Data-Loss Prevention failed: ' + JSON.stringify({ staticSyncGuards, syncHardeningTest }));
        }

        // Test 63: v5.9.43 AI Snap Base Macro Sync, Authoritative Meal Sanitizer & Milestone Auto-Dismiss
        console.log('Running Test 63: v5.9.43 AI Snap Base Macro Sync, Authoritative Sanitizer & Milestone Auto-Dismiss...');
        const baseMacroSyncTest = await evalJs(`(async () => {
            const origStateSnapshot = JSON.parse(JSON.stringify(state));
            const origStorage = localStorage.getItem(STORAGE_KEY);
            const origRecents = localStorage.getItem('novafit_recent_photos');
            const today = getTodayStr();
            const sessionKey = 'novafit_celebrated_milestones_' + today;
            const origSession = sessionStorage.getItem(sessionKey);
            const origAlerts = window.alert;
            window.alert = () => {};

            try {
                // Ensure banner is reset and water milestone won't mask protein milestone
                sessionStorage.removeItem(sessionKey);
                if (typeof dismissMilestoneCelebration === 'function') dismissMilestoneCelebration({ stopConfetti: true });
                await new Promise(r => setTimeout(r, 450));
                state.waterByDate[today] = 0;

                // 1. AI Snap manual edit without multiplier updates base* on save
                state.logsByDate[today] = [];
                renderAiAnalysisResult({
                    foodName: 'กับข้าว',
                    cal: 500,
                    p: 400,
                    c: 150,
                    f: 20,
                    sugar: 10,
                    sodium: 800,
                    servingSize: '1 ที่'
                }, true);
                document.getElementById('aiResP').value = '25';
                document.getElementById('aiResSugar').value = '2';
                document.getElementById('aiResSodium').value = '100';
                saveAiAnalyzedMeal();
                const saved1 = state.logsByDate[today][0];
                const manualEditSaveOk = !!saved1 &&
                    saved1.p === 25 && saved1.baseP === 25 &&
                    saved1.sugar === 2 && saved1.baseSugar === 2 &&
                    saved1.sodium === 100 && saved1.baseSodium === 100;

                // 2. AI Snap manual edit + input event + 2x multiplier scales edited value (50, not 800)
                state.logsByDate[today] = [];
                renderAiAnalysisResult({
                    foodName: 'กับข้าว',
                    cal: 500,
                    p: 400,
                    c: 150,
                    f: 20,
                    servingSize: '1 ที่'
                }, true);
                const aiResP = document.getElementById('aiResP');
                aiResP.value = '25';
                aiResP.dispatchEvent(new Event('input', { bubbles: true }));
                setAiResultPortionMultiplier(2);
                const scaledInputVal = document.getElementById('aiResP').value;
                saveAiAnalyzedMeal();
                const saved2 = state.logsByDate[today][0];
                const multAfterEditOk = scaledInputVal === '50' && !!saved2 &&
                    saved2.p === 50 && saved2.baseP === 25 && saved2.portion === 2;

                // 3. loadState() auto-heals corrupted localStorage baseP without clobbering p or triggering milestone
                sessionStorage.removeItem(sessionKey);
                if (typeof dismissMilestoneCelebration === 'function') dismissMilestoneCelebration({ stopConfetti: true });
                await new Promise(r => setTimeout(r, 450));
                const corruptState = JSON.parse(JSON.stringify(origStateSnapshot));
                corruptState.waterByDate[today] = 0;
                corruptState.logsByDate[today] = [{
                    id: 'corrupt_1', name: 'กับข้าว', meal: 'lunch',
                    cal: 500, baseCal: 500, p: 25, baseP: 400,
                    c: 150, baseC: 150, f: 20, baseF: 20,
                    portion: 1, time: '14:35'
                }];
                localStorage.setItem(STORAGE_KEY, JSON.stringify(corruptState));
                loadState();
                renderAll();
                const loadedItem = state.logsByDate[today][0];
                const bannerEl = document.getElementById('milestoneCelebrationBanner');
                const loadStateHealOk = !!loadedItem &&
                    loadedItem.p === 25 && loadedItem.baseP === 25 &&
                    bannerEl.classList.contains('hidden');

                // 4. updateMealItemPortion(id, 0.5) on a corrupted item scales to 37.5, NOT 600
                state.logsByDate[today] = [{
                    id: 'corrupt_2', name: 'กับข้าว', meal: 'lunch',
                    cal: 500, baseCal: 500, p: 25, baseP: 400,
                    c: 150, baseC: 150, f: 20, baseF: 20,
                    portion: 1, time: '14:35'
                }];
                updateMealItemPortion('corrupt_2', 0.5);
                const resizedItem = state.logsByDate[today][0];
                const portionResizeHealOk = !!resizedItem &&
                    resizedItem.portion === 1.5 && resizedItem.p === 37.5 && resizedItem.baseP === 25;

                // 5. applyCloudState heals corrupted cloud baseP and flags localHadExtraData === true
                state.logsByDate[today] = [];
                const corruptedCloud = JSON.parse(JSON.stringify(state));
                corruptedCloud.logsByDate[today] = [{
                    id: 'corrupt_cloud_1', name: 'กับข้าว', meal: 'lunch',
                    cal: 500, baseCal: 500, p: 25, baseP: 400,
                    c: 150, baseC: 150, f: 20, baseF: 20,
                    portion: 1, time: '14:35'
                }];
                const cloudRes = window.applyCloudState(corruptedCloud, true);
                const cloudItem = state.logsByDate[today][0];
                const cloudHealOk = !!cloudRes && cloudRes.localHadExtraData === true &&
                    !!cloudItem && cloudItem.p === 25 && cloudItem.baseP === 25;

                // 6. Milestone triggers on high-protein meal and auto-dismisses + clears sessionStorage on delete
                sessionStorage.removeItem(sessionKey);
                if (typeof dismissMilestoneCelebration === 'function') dismissMilestoneCelebration({ stopConfetti: true });
                await new Promise(r => setTimeout(r, 450));
                state.waterByDate[today] = 0;
                state.logsByDate[today] = [{
                    id: 'high_p_1', name: 'อกไก่ยักษ์ทดสอบ', meal: 'lunch',
                    cal: 850, baseCal: 850, p: 200, baseP: 200,
                    c: 0, baseC: 0, f: 5, baseF: 5,
                    portion: 1, time: '12:00'
                }];
                renderAll();
                const bannerShownOnAdd = !bannerEl.classList.contains('hidden');
                const flagSetOnAdd = JSON.parse(sessionStorage.getItem(sessionKey) || '[]').includes('protein');
                removeFoodItem('high_p_1');
                await new Promise(r => setTimeout(r, 450));
                const bannerHiddenOnDelete = bannerEl.classList.contains('hidden');
                const flagClearedOnDelete = !JSON.parse(sessionStorage.getItem(sessionKey) || '[]').includes('protein');

                return {
                    manualEditSaveOk,
                    multAfterEditOk,
                    loadStateHealOk,
                    portionResizeHealOk,
                    cloudHealOk,
                    bannerShownOnAdd,
                    flagSetOnAdd,
                    bannerHiddenOnDelete,
                    flagClearedOnDelete
                };
            } finally {
                window.alert = origAlerts;
                if (origRecents === null) localStorage.removeItem('novafit_recent_photos');
                else localStorage.setItem('novafit_recent_photos', origRecents);
                if (origSession === null) sessionStorage.removeItem(sessionKey);
                else sessionStorage.setItem(sessionKey, origSession);
                if (typeof dismissMilestoneCelebration === 'function') dismissMilestoneCelebration({ stopConfetti: true });
                Object.keys(state).forEach(k => delete state[k]);
                Object.assign(state, origStateSnapshot);
                window.state = state;
                if (origStorage === null) localStorage.removeItem(STORAGE_KEY);
                else localStorage.setItem(STORAGE_KEY, origStorage);
                renderAll();
            }
        })()`);
        console.log('AI Snap base macro sync & milestone revocation verified:', baseMacroSyncTest);
        if (!baseMacroSyncTest || !Object.values(baseMacroSyncTest).every(Boolean)) {
            throw new Error('Test 63: AI Snap Base Macro Sync, Authoritative Sanitizer & Milestone Auto-Dismiss failed: ' + JSON.stringify(baseMacroSyncTest));
        }

        // Test 64: v5.9.44 Actionable Push Deep-Links & SW Push Handler
        console.log('Running Test 64: v5.9.44 Actionable Push Deep-Links & SW Push Handler...');
        const swSrc = fs.readFileSync(path.join(PUBLIC_DIR, 'sw.js'), 'utf8');
        const staticDeepLinkChecks = {
            hasPostMessage: swSrc.includes('NOVAFIT_PUSH_ACTION') && swSrc.includes('client.postMessage'),
            extractsActionAndMeal: swSrc.includes('json.data.action') && swSrc.includes('json.data.meal')
        };
        const deepLinkTest = await evalJs(`(async () => {
            const origMeal = state.activeMeal;
            const origTab = typeof window.getMobileHealthTab === 'function' ? window.getMobileHealthTab() : 'today';
            try {
                const hasFns = typeof window.handleNotificationDeepLink === 'function' &&
                    typeof window.consumePushDeepLinkFromUrl === 'function';

                // 1. ai_snap with dinner sets activeMeal + opens #aiSnapModal
                const rSnap = window.handleNotificationDeepLink('ai_snap', 'dinner');
                const aiSnapModal = document.getElementById('aiSnapModal');
                const snapOk = rSnap === true && state.activeMeal === 'dinner' && aiSnapModal && !aiSnapModal.classList.contains('hidden');
                if (typeof window.closeAiSnapModal === 'function') window.closeAiSnapModal();

                // 2. daily_report opens #dailyReportModal
                const rRep = window.handleNotificationDeepLink('daily_report');
                const repModal = document.getElementById('dailyReportModal');
                const repOk = rRep === true && repModal && !repModal.classList.contains('hidden');
                if (typeof window.closeDailyReportModal === 'function') window.closeDailyReportModal();

                // 3. water -> switches mobile tab to health
                const rWater = window.handleNotificationDeepLink('water');
                const waterOk = rWater === true && window.getMobileHealthTab() === 'health';

                // 4. supplements -> health tab
                const rSupp = window.handleNotificationDeepLink('supplements');
                const suppOk = rSupp === true && window.getMobileHealthTab() === 'health';

                // 5. fasting -> today tab
                const rFast = window.handleNotificationDeepLink('fasting');
                const fastOk = rFast === true && window.getMobileHealthTab() === 'today';

                // 6. food_search with lunch -> sets meal + food tab
                const rFood = window.handleNotificationDeepLink('food_search', 'lunch');
                const foodOk = rFood === true && state.activeMeal === 'lunch' && window.getMobileHealthTab() === 'food';

                // 7. unknown returns false
                const unknownFalse = window.handleNotificationDeepLink('nonexistent_action') === false;

                // 8. consumePushDeepLinkFromUrl opens modal and cleans query string
                window.history.replaceState({}, '', window.location.pathname + '?action=daily_report');
                const consumed = window.consumePushDeepLinkFromUrl();
                const urlCleaned = window.location.search === '';
                const urlModalOpen = repModal && !repModal.classList.contains('hidden');
                if (typeof window.closeDailyReportModal === 'function') window.closeDailyReportModal();

                return { hasFns, snapOk, repOk, waterOk, suppOk, fastOk, foodOk, unknownFalse, consumed, urlCleaned, urlModalOpen };
            } finally {
                if (typeof window.closeAiSnapModal === 'function') window.closeAiSnapModal();
                if (typeof window.closeDailyReportModal === 'function') window.closeDailyReportModal();
                state.activeMeal = origMeal;
                if (typeof window.setMobileHealthTab === 'function') window.setMobileHealthTab(origTab);
                if (typeof window.history.replaceState === 'function') {
                    window.history.replaceState({}, '', window.location.pathname + window.location.hash);
                }
                renderAll();
            }
        })()`);
        console.log('Actionable Push Deep-Links verified:', { staticDeepLinkChecks, deepLinkTest });
        if (!Object.values(staticDeepLinkChecks).every(Boolean) ||
            !deepLinkTest || !Object.values(deepLinkTest).every(Boolean)) {
            throw new Error('Test 64: Actionable Push Deep-Links & SW Push Handler failed: ' + JSON.stringify({ staticDeepLinkChecks, deepLinkTest }));
        }

        ws.close();
        console.log('========================================');
        console.log('🎉 ALL BROWSER CDP INTEGRATION TESTS PASSED 100%!');
        console.log('========================================');
    } catch (err) {
        console.error('❌ Browser integration test failed:', err);
        process.exitCode = 1;
    } finally {
        chrome.kill();
        server.close();
    }
});
