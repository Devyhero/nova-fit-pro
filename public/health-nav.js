/**
 * NovaFit Pro - Health-First Hero, 7-Day Date Strip, Native Mobile Multi-Tab Nav & Step 3 Health Depth
 * Standalone module (keeps app.js slim and isolates layout/nav/wellness logic).
 * Desktop (>= 1024px) always displays the complete 2-column dashboard via CSS media query.
 */
(function () {
    'use strict';

    const THAI_SHORT_DAYS = ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'];
    const STICKY_HEADER_OFFSET = 76;

    const ALL_MANAGED_IDS = [
        'card_date_bar',
        'card_pet_companion',
        'card_target',
        'card_food_search',
        'card_meals',
        'card_water',
        'card_supplements',
        'card_workout',
        'card_analytics',
        'card_recommendations',
        'card_period_tracker',
        'nfCompanionQuickLinks'
    ];

    const MOBILE_TAB_CARDS = {
        today: ['card_date_bar', 'card_target', 'card_meals'],
        food: ['card_date_bar', 'card_food_search', 'card_meals'],
        health: ['card_date_bar', 'card_water', 'card_analytics', 'card_workout', 'card_supplements', 'card_period_tracker'],
        companion: ['card_pet_companion', 'card_recommendations', 'nfCompanionQuickLinks'],
        all: ALL_MANAGED_IDS.filter(id => id !== 'nfCompanionQuickLinks')
    };

    let _activeNavTab = 'today';
    let _tabInitialized = false;
    let _lastCtx = null;

    function formatIsoLocal(dateObj) {
        const y = dateObj.getFullYear();
        const m = String(dateObj.getMonth() + 1).padStart(2, '0');
        const d = String(dateObj.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    }

    function getTodayIsoSafe() {
        if (typeof window.getTodayStr === 'function') return window.getTodayStr();
        return formatIsoLocal(new Date());
    }

    function addDaysIso(isoStr, days) {
        const dt = new Date(`${isoStr}T00:00:00`);
        dt.setDate(dt.getDate() + days);
        return formatIsoLocal(dt);
    }

    function renderWeekDateStrip(selectedIso) {
        const strip = document.getElementById('nfWeekDateStrip');
        if (!strip) return;

        const todayIso = getTodayIsoSafe();
        const selIso = selectedIso || window.state?.selectedDate || todayIso;

        const defaultStart = addDaysIso(todayIso, -6);
        const startIso = (selIso < defaultStart || selIso > todayIso)
            ? addDaysIso(selIso, -3)
            : defaultStart;

        const logsByDate = window.state?.logsByDate || {};
        const buttons = [];

        for (let i = 0; i < 7; i++) {
            const iso = addDaysIso(startIso, i);
            const dt = new Date(`${iso}T00:00:00`);
            const dayName = THAI_SHORT_DAYS[dt.getDay()];
            const dayNum = dt.getDate();
            const isSelected = iso === selIso;
            const isToday = iso === todayIso;
            const hasLogs = Array.isArray(logsByDate[iso]) && logsByDate[iso].length > 0;

            let btnClass;
            let dotClass;
            if (isSelected) {
                btnClass = 'bg-emerald-500 text-white shadow-sm shadow-emerald-500/30 font-bold';
                dotClass = hasLogs ? 'bg-white' : 'bg-transparent';
            } else if (isToday) {
                btnClass = 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 font-semibold';
                dotClass = hasLogs ? 'bg-emerald-500' : 'bg-transparent';
            } else {
                btnClass = 'bg-slate-50 dark:bg-slate-700/40 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 border border-transparent';
                dotClass = hasLogs ? 'bg-emerald-500' : 'bg-transparent';
            }

            buttons.push(`
                <button type="button" onclick="onDateChange('${iso}')" data-date-iso="${iso}"
                    aria-label="เลือกวันที่ ${iso}" aria-pressed="${isSelected}"
                    class="min-h-[52px] rounded-xl flex flex-col items-center justify-center gap-0.5 transition cursor-pointer active:scale-95 ${btnClass}">
                    <span class="text-[10px] leading-none opacity-80">${dayName}</span>
                    <span class="text-xs sm:text-sm font-bold tabular-nums leading-tight">${dayNum}</span>
                    <span class="w-1.5 h-1.5 rounded-full ${dotClass}"></span>
                </button>
            `);
        }

        strip.innerHTML = buttons.join('');
    }

    function syncTodayQuickStrip(dStr, waterGlasses, waterTarget) {
        const waterEl = document.getElementById('nfQuickWaterVal');
        const suppEl = document.getElementById('nfQuickSuppVal');
        const petEl = document.getElementById('nfQuickPetVal');

        if (waterEl) {
            waterEl.textContent = `${waterGlasses}/${waterTarget} แก้ว`;
        }

        if (suppEl) {
            const st = window.state || {};
            const suppList = Array.isArray(st.supplementsList) ? st.supplementsList : (Array.isArray(st.supplements) ? st.supplements : []);
            const total = suppList.length || 7;
            const dayMap = st.supplementsByDate && st.supplementsByDate[dStr];
            let taken = 0;
            if (Array.isArray(dayMap)) {
                taken = dayMap.length;
            } else if (dayMap && typeof dayMap === 'object') {
                taken = Object.values(dayMap).filter(Boolean).length;
            }
            suppEl.textContent = `${taken}/${total}`;
        }

        if (petEl) {
            const petId = window.state?.pet?.selectedPetId;
            const nickname = (petId && window.PET_DATA && window.PET_DATA[petId]?.nickname) || '';
            petEl.textContent = nickname || 'ดูคู่หู';
        }
    }

    // ==========================================
    // STEP 3A: 7-DAY MOVING AVERAGE WEIGHT TREND
    // ==========================================
    function computeWeightTrend7d(anchorIso) {
        const anchor = anchorIso || window.state?.selectedDate || getTodayIsoSafe();
        const weightsByDate = window.state?.weightsByDate || {};

        const curStart = addDaysIso(anchor, -6);
        const prevStart = addDaysIso(anchor, -13);
        const prevEnd = addDaysIso(anchor, -7);

        const curEntries = [];
        const prevEntries = [];

        Object.keys(weightsByDate).forEach(dateKey => {
            const val = Number(weightsByDate[dateKey]);
            if (!isFinite(val) || val <= 0) return;
            if (dateKey >= curStart && dateKey <= anchor) {
                curEntries.push({ date: dateKey, weight: val });
            } else if (dateKey >= prevStart && dateKey <= prevEnd) {
                prevEntries.push({ date: dateKey, weight: val });
            }
        });

        curEntries.sort((a, b) => a.date.localeCompare(b.date));
        prevEntries.sort((a, b) => a.date.localeCompare(b.date));

        const avgOf = arr => arr.length === 0
            ? null
            : Math.round((arr.reduce((s, x) => s + x.weight, 0) / arr.length) * 10) / 10;

        const currentAvg = avgOf(curEntries);
        const prevAvg = avgOf(prevEntries);

        let deltaKg = null;
        if (currentAvg !== null && prevAvg !== null) {
            deltaKg = Math.round((currentAvg - prevAvg) * 10) / 10;
        } else if (curEntries.length >= 2) {
            deltaKg = Math.round((curEntries[curEntries.length - 1].weight - curEntries[0].weight) * 10) / 10;
        }

        return {
            anchor,
            currentAvg,
            currentCount: curEntries.length,
            prevAvg,
            prevCount: prevEntries.length,
            deltaKg
        };
    }

    function renderWeightTrendCard(dStr) {
        const card = document.getElementById('nfWeightTrendCard');
        if (!card) return;

        const trend = computeWeightTrend7d(dStr);
        if (trend.currentAvg === null) {
            card.innerHTML = `
                <div class="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-2">
                    <span class="w-6 h-6 rounded-lg bg-slate-200/70 dark:bg-slate-700 flex items-center justify-center shrink-0">
                        <svg class="w-3.5 h-3.5 text-slate-500 dark:text-slate-300" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
                        </svg>
                    </span>
                    <span>บันทึกน้ำหนักอย่างน้อย 2 วันในรอบสัปดาห์ เพื่อคำนวณเส้นแนวโน้มเฉลี่ย 7 วัน</span>
                </div>
            `;
            return;
        }

        let deltaPill = '';
        if (trend.deltaKg !== null) {
            if (trend.deltaKg < 0) {
                deltaPill = `<span class="text-[10px] px-2 py-0.5 rounded-full font-bold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 tabular-nums">↓ ${trend.deltaKg.toFixed(1)} กก.</span>`;
            } else if (trend.deltaKg > 0) {
                deltaPill = `<span class="text-[10px] px-2 py-0.5 rounded-full font-bold bg-amber-500/15 text-amber-600 dark:text-amber-400 tabular-nums">↑ +${trend.deltaKg.toFixed(1)} กก.</span>`;
            } else {
                deltaPill = `<span class="text-[10px] px-2 py-0.5 rounded-full font-bold bg-sky-500/15 text-sky-600 dark:text-sky-400">คงที่</span>`;
            }
        }

        card.innerHTML = `
            <div class="flex items-center justify-between gap-2 flex-wrap">
                <div class="flex items-center gap-2">
                    <span class="w-7 h-7 rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                        <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
                        </svg>
                    </span>
                    <div>
                        <div class="text-[10px] font-semibold text-slate-500 dark:text-slate-400">น้ำหนักเฉลี่ย 7 วัน (จาก ${trend.currentCount} วัน)</div>
                        <div class="text-sm font-black text-slate-800 dark:text-slate-100 tabular-nums">${trend.currentAvg.toFixed(1)} กก.</div>
                    </div>
                </div>
                ${deltaPill}
            </div>
            <p class="text-[10px] text-slate-500 dark:text-slate-400 mt-1.5 leading-snug">ค่าเฉลี่ย 7 วันช่วยลดความกังวลจากน้ำหนักน้ำที่ขึ้นลงรายวัน</p>
        `;
    }

    // ==========================================
    // STEP 3B: 1-TAP DAILY CHECK-IN & HEALTH SCORE
    // ==========================================
    function computeDailyHealthScore(ctx, checkIn) {
        const c = ctx || {};
        const targets = c.targets || {};
        const sumCal = Number(c.sumCal) || 0;
        const sumP = Number(c.sumP) || 0;
        const waterGlasses = Number(c.waterGlasses) || 0;
        const targetCal = Math.max(1, Number(targets.targetCal) || 2000);
        const pGram = Math.max(1, Number(targets.pGram) || 100);
        const waterTarget = Math.max(1, Number(targets.waterTargetGlasses) || 8);

        const proteinPts = Math.min(35, Math.round((sumP / pGram) * 35));
        const waterPts = Math.min(25, Math.round((waterGlasses / waterTarget) * 25));

        let calPts = 0;
        if (sumCal > 0) {
            const ratio = sumCal / targetCal;
            if (ratio >= 0.8 && ratio <= 1.08) {
                calPts = 25;
            } else if (ratio < 0.8) {
                calPts = Math.round((sumCal / (targetCal * 0.8)) * 25);
            } else {
                calPts = Math.max(8, 25 - Math.round((ratio - 1.08) * 60));
            }
        }

        let checkInPts = 0;
        if (checkIn && typeof checkIn === 'object') {
            if (checkIn.sleep === 'optimal' || checkIn.sleep === 'high') checkInPts += 10;
            else if (checkIn.sleep === 'low') checkInPts += 5;

            if (checkIn.energy === 'normal' || checkIn.energy === 'high') checkInPts += 5;
            else if (checkIn.energy === 'low') checkInPts += 3;
        }

        return Math.min(100, Math.max(0, proteinPts + waterPts + calPts + checkInPts));
    }

    function getCheckInAdvice(checkIn) {
        if (!checkIn || (!checkIn.sleep && !checkIn.energy)) {
            return 'แตะบันทึกการนอนและพลังงานวันนี้ เพื่อรับคำแนะนำที่เข้ากับสภาพร่างกาย';
        }
        if (checkIn.sleep === 'low') {
            return 'นอนน้อยกว่า 6 ชม. ร่างกายอาจโหยคาร์บและของหวานง่าย แนะนำเน้นโปรตีนมื้อเช้าและดื่มน้ำเพิ่มนะครับ';
        }
        if (checkIn.energy === 'low') {
            return 'วันนี้พลังงานต่ำ พักผ่อนให้พอและเลือกคาร์บเชิงซ้อนย่อยง่าย ไม่ต้องฝืนออกกำลังกายหนักเกินไปนะครับ';
        }
        if (checkIn.sleep === 'optimal' && checkIn.energy === 'high') {
            return 'พักผ่อนเต็มอิ่มและพลังงานดีมาก วันนี้เหมาะกับการออกกำลังกายและเก็บโปรตีนให้ถึงเป้าหมายครับ';
        }
        if (checkIn.sleep === 'high') {
            return 'พักผ่อนเต็มที่ 8 ชม.+ ร่างกายฟื้นตัวดีมาก รักษาจังหวะการกินและดื่มน้ำให้สม่ำเสมอนะครับ';
        }
        return 'บันทึกเช็กอินวันนี้แล้ว ติดตามการนอนและพลังงานควบคู่กับโภชนาการช่วยให้คุมเป้าหมายได้ยั่งยืนขึ้นครับ';
    }

    function renderDailyCheckIn(dStr, ctx) {
        const bar = document.getElementById('nfDailyCheckInBar');
        if (!bar) return;

        const st = window.state || {};
        const checkIn = (st.checkInByDate && st.checkInByDate[dStr]) || {};

        bar.querySelectorAll('[data-checkin-field][data-checkin-val]').forEach(btn => {
            const field = btn.getAttribute('data-checkin-field');
            const val = btn.getAttribute('data-checkin-val');
            const active = checkIn[field] === val;
            btn.classList.toggle('bg-emerald-500', active);
            btn.classList.toggle('text-white', active);
            btn.classList.toggle('border-emerald-500', active);
            btn.classList.toggle('shadow-xs', active);
            btn.classList.toggle('bg-white', !active);
            btn.classList.toggle('dark:bg-slate-800', !active);
            btn.classList.toggle('text-slate-600', !active);
            btn.classList.toggle('dark:text-slate-300', !active);
            btn.classList.toggle('border-slate-200', !active);
            btn.classList.toggle('dark:border-slate-700', !active);
            btn.setAttribute('aria-pressed', String(active));
        });

        const adviceEl = document.getElementById('nfCheckInAdviceText');
        if (adviceEl) {
            adviceEl.textContent = getCheckInAdvice(checkIn);
        }

        const scoreBadge = document.getElementById('nfDailyHealthScoreBadge');
        if (scoreBadge) {
            const score = computeDailyHealthScore(ctx || _lastCtx || {}, checkIn);
            scoreBadge.textContent = `สมดุลสุขภาพ ${score}/100`;
            scoreBadge.className = score >= 75
                ? 'text-[10px] px-2 py-0.5 rounded-full font-bold tabular-nums bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25'
                : score >= 40
                    ? 'text-[10px] px-2 py-0.5 rounded-full font-bold tabular-nums bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-500/25'
                    : 'text-[10px] px-2 py-0.5 rounded-full font-bold tabular-nums bg-slate-200/80 dark:bg-slate-700 text-slate-600 dark:text-slate-300';
        }
    }

    function setDailyHealthCheckIn(field, value) {
        if (!window.state) return;
        if (field !== 'sleep' && field !== 'energy') return;

        const dStr = window.state.selectedDate || getTodayIsoSafe();
        if (!window.state.checkInByDate || typeof window.state.checkInByDate !== 'object') {
            window.state.checkInByDate = {};
        }
        if (!window.state.checkInByDate[dStr] || typeof window.state.checkInByDate[dStr] !== 'object') {
            window.state.checkInByDate[dStr] = {};
        }

        // Toggle off if already selected
        if (window.state.checkInByDate[dStr][field] === value) {
            delete window.state.checkInByDate[dStr][field];
        } else {
            window.state.checkInByDate[dStr][field] = value;
        }

        if (typeof window.playSound === 'function') window.playSound('click');
        if (typeof window.saveState === 'function') window.saveState();
        if (typeof window.triggerCloudSync === 'function') window.triggerCloudSync(false);

        renderDailyCheckIn(dStr, _lastCtx);
    }

    // ==========================================
    // STEP 3C: WHO SUGAR & SODIUM GUARDRAIL (ALWAYS VISIBLE)
    // ==========================================
    function renderHealthGuardrail(dStr) {
        const row = document.getElementById('nfHealthGuardrailRow');
        if (!row) return;

        row.classList.remove('hidden');

        const logs = window.state?.logsByDate?.[dStr] || [];
        let totalSugar = 0;
        let totalSodium = 0;
        logs.forEach(m => {
            totalSugar += Number(m?.sugar) || 0;
            totalSodium += Number(m?.sodium) || 0;
        });

        const sugarEl = document.getElementById('nfGuardrailSugar');
        const sodiumEl = document.getElementById('nfGuardrailSodium');
        const sugarBar = document.getElementById('barSugar');
        const sodiumBar = document.getElementById('barSodium');
        const tipEl = document.getElementById('nfGuardrailTip');

        const SUGAR_LIMIT = 24;
        const SODIUM_LIMIT = 2000;
        const cleanSugar = Math.round(totalSugar * 10) / 10;
        const cleanSodium = Math.round(totalSodium);

        const tierTextColor = (val, limit) => {
            const r = val / limit;
            if (r > 1) return 'text-rose-600 dark:text-rose-400';
            if (r > 0.75) return 'text-amber-600 dark:text-amber-400';
            return 'text-emerald-600 dark:text-emerald-400';
        };
        const tierBarColor = (val, limit) => {
            const r = val / limit;
            if (r > 1) return 'bg-rose-500';
            if (r > 0.75) return 'bg-amber-500';
            return 'bg-emerald-500';
        };

        if (sugarEl) {
            sugarEl.textContent = `${cleanSugar} / ${SUGAR_LIMIT}g`;
            sugarEl.className = `font-bold tabular-nums truncate ${tierTextColor(cleanSugar, SUGAR_LIMIT)}`;
        }
        if (sodiumEl) {
            sodiumEl.textContent = `${cleanSodium.toLocaleString()} / 2,000mg`;
            sodiumEl.className = `font-bold tabular-nums truncate ${tierTextColor(cleanSodium, SODIUM_LIMIT)}`;
        }
        if (sugarBar) {
            const pct = Math.min(100, Math.round((cleanSugar / SUGAR_LIMIT) * 100));
            sugarBar.style.width = `${pct}%`;
            sugarBar.className = `h-full ${tierBarColor(cleanSugar, SUGAR_LIMIT)} progress-bar-smooth`;
        }
        if (sodiumBar) {
            const pct = Math.min(100, Math.round((cleanSodium / SODIUM_LIMIT) * 100));
            sodiumBar.style.width = `${pct}%`;
            sodiumBar.className = `h-full ${tierBarColor(cleanSodium, SODIUM_LIMIT)} progress-bar-smooth`;
        }
        if (tipEl) {
            const overSugar = cleanSugar > SUGAR_LIMIT;
            const overSodium = cleanSodium > SODIUM_LIMIT;
            const nearSugar = cleanSugar > SUGAR_LIMIT * 0.75;
            const nearSodium = cleanSodium > SODIUM_LIMIT * 0.75;

            if (overSugar && overSodium) {
                tipEl.textContent = '⚠️ น้ำตาลและโซเดียมเกินเกณฑ์ WHO วันนี้ แนะนำลดเครื่องดื่มหวาน/ปรุงรสและดื่มน้ำเปล่าเพิ่มนะครับ';
                tipEl.className = 'text-[10px] text-rose-600 dark:text-rose-400 font-medium leading-snug';
            } else if (overSugar) {
                tipEl.textContent = '⚠️ น้ำตาลเกินเกณฑ์ 24g ต่อวันแล้ว แนะนำงดของหวานและเลือกเครื่องดื่มไม่หวานในมื้อถัดไปครับ';
                tipEl.className = 'text-[10px] text-rose-600 dark:text-rose-400 font-medium leading-snug';
            } else if (overSodium) {
                tipEl.textContent = '⚠️ โซเดียมเกินเกณฑ์ 2,000mg ต่อวันแล้ว แนะนำดื่มน้ำเปล่าเพิ่มและหลีกเลี่ยงซดน้ำซุปหรือน้ำจิ้มนะครับ';
                tipEl.className = 'text-[10px] text-rose-600 dark:text-rose-400 font-medium leading-snug';
            } else if (nearSugar || nearSodium) {
                tipEl.textContent = '⚡ ใกล้ถึงเกณฑ์แนะนำต่อวันแล้ว ระวังของหวานและเครื่องปรุงรสในมื้อถัดไปนะครับ';
                tipEl.className = 'text-[10px] text-amber-600 dark:text-amber-400 font-medium leading-snug';
            } else {
                tipEl.textContent = 'เกณฑ์แนะนำต่อวัน: น้ำตาล ≤ 24g (6 ช้อนชา) • โซเดียม ≤ 2,000mg (ค่าประมาณ)';
                tipEl.className = 'text-[10px] text-slate-400 leading-snug';
            }
        }
    }

    function setBottomNavActive(tabId) {
        const nav = document.getElementById('nfBottomNav');
        if (!nav) return;

        nav.querySelectorAll('[data-nav-tab]').forEach(btn => {
            const isActive = btn.getAttribute('data-nav-tab') === tabId;
            btn.classList.toggle('text-emerald-600', isActive);
            btn.classList.toggle('dark:text-emerald-400', isActive);
            btn.classList.toggle('font-bold', isActive);
            btn.classList.toggle('text-slate-500', !isActive);
            btn.classList.toggle('dark:text-slate-400', !isActive);
            btn.classList.toggle('font-medium', !isActive);
            if (isActive) {
                btn.setAttribute('aria-current', 'page');
            } else {
                btn.removeAttribute('aria-current');
            }
        });
    }

    function scrollToCardWithOffset(cardId) {
        const el = document.getElementById(cardId);
        if (!el) return;
        const top = Math.max(0, el.getBoundingClientRect().top + window.scrollY - STICKY_HEADER_OFFSET);
        window.scrollTo({ top, behavior: 'smooth' });
    }

    function expandSectionIfCollapsed(sectionId) {
        const body = document.getElementById(`body_${sectionId}`);
        if (!body) return;
        if (body.classList.contains('is-collapsed') || body.classList.contains('hidden')) {
            if (typeof window.toggleCardSection === 'function') {
                window.toggleCardSection(sectionId);
            }
        }
    }

    function applyMobileTabView(tabId, options = {}) {
        const opts = options && typeof options === 'object' ? options : {};
        const resolved = MOBILE_TAB_CARDS[tabId] ? tabId : 'today';
        const allowed = MOBILE_TAB_CARDS[resolved];

        _activeNavTab = resolved;
        _tabInitialized = true;

        ALL_MANAGED_IDS.forEach(id => {
            const el = document.getElementById(id);
            if (!el) return;
            const visible = allowed.includes(id);
            el.classList.toggle('nf-tab-hidden', !visible);
            if (opts.animate && visible) {
                el.classList.remove('nf-tab-enter');
                void el.offsetWidth;
                el.classList.add('nf-tab-enter');
            }
        });

        setBottomNavActive(resolved);

        if (opts.focusCardId) {
            if (opts.focusCardId === 'card_supplements') {
                expandSectionIfCollapsed('section_supplements');
            } else if (opts.focusCardId === 'card_meals') {
                expandSectionIfCollapsed('section_meals');
            } else if (opts.focusCardId === 'card_analytics') {
                expandSectionIfCollapsed('section_analytics');
            }
            requestAnimationFrame(() => scrollToCardWithOffset(opts.focusCardId));
        } else if (opts.scrollToTop) {
            window.scrollTo({ top: 0, behavior: opts.instant ? 'instant' : 'smooth' });
        }
    }

    function navigateHealthTab(tabId, focusCardId) {
        if (tabId === 'profile') {
            if (typeof window.openProfileSettingsModal === 'function') {
                window.openProfileSettingsModal();
            }
            return;
        }

        if (tabId === 'meals') {
            applyMobileTabView('today', {
                animate: true,
                scrollToTop: false,
                focusCardId: focusCardId || 'card_meals'
            });
            return;
        }

        applyMobileTabView(tabId, {
            animate: true,
            scrollToTop: !focusCardId,
            focusCardId
        });
    }

    function syncHealthNavAndHero(ctx) {
        if (!ctx || typeof ctx !== 'object') return;
        _lastCtx = ctx;
        const {
            dStr,
            sumCal = 0,
            remCal = 0,
            remP = 0,
            remC = 0,
            remF = 0,
            burnedCal = 0,
            waterGlasses = 0,
            targets = {}
        } = ctx;

        const hero = document.getElementById('nfRemainingHero');
        const labelEl = document.getElementById('nfRemCalLabel');
        const valueEl = document.getElementById('nfRemCalValue');
        const eatenEl = document.getElementById('nfHeroEaten');
        const burnedEl = document.getElementById('nfHeroBurned');
        const targetEl = document.getElementById('nfHeroTarget');
        const remPEl = document.getElementById('nfRemP');
        const remCEl = document.getElementById('nfRemC');
        const remFEl = document.getElementById('nfRemF');
        const sheetWaterEl = document.getElementById('nfSheetWaterCount');

        const isOver = remCal < 0;
        const targetCal = Number(targets.targetCal) || 0;
        const waterTarget = Number(targets.waterTargetGlasses) || 8;

        if (labelEl) {
            if (remCal > 0) labelEl.textContent = 'พลังงานที่ทานได้อีกวันนี้';
            else if (remCal === 0) labelEl.textContent = 'ถึงเป้าหมายพอดี';
            else labelEl.textContent = 'เกินเป้าหมายวันนี้';
        }

        if (valueEl) {
            valueEl.textContent = isOver
                ? `+${Math.abs(Math.round(remCal)).toLocaleString()}`
                : `${Math.round(remCal).toLocaleString()}`;
            valueEl.classList.toggle('text-emerald-600', !isOver);
            valueEl.classList.toggle('dark:text-emerald-400', !isOver);
            valueEl.classList.toggle('text-rose-600', isOver);
            valueEl.classList.toggle('dark:text-rose-400', isOver);
        }

        if (hero) {
            hero.classList.toggle('border-emerald-500/25', !isOver);
            hero.classList.toggle('border-rose-500/35', isOver);
            hero.classList.toggle('from-emerald-500/10', !isOver);
            hero.classList.toggle('to-teal-500/5', !isOver);
            hero.classList.toggle('from-rose-500/10', isOver);
            hero.classList.toggle('to-orange-500/5', isOver);
        }

        if (eatenEl) eatenEl.textContent = Math.round(sumCal).toLocaleString();
        if (burnedEl) burnedEl.textContent = Math.round(burnedCal).toLocaleString();
        if (targetEl) targetEl.textContent = Math.round(targetCal).toLocaleString();

        if (remPEl) remPEl.textContent = `${Math.max(0, Math.round(remP))}g`;
        if (remCEl) remCEl.textContent = `${Math.max(0, Math.round(remC))}g`;
        if (remFEl) remFEl.textContent = `${Math.max(0, Math.round(remF))}g`;
        if (sheetWaterEl) sheetWaterEl.textContent = `${waterGlasses} / ${waterTarget} แก้ว`;

        syncTodayQuickStrip(dStr, waterGlasses, waterTarget);
        renderWeekDateStrip(dStr);
        renderWeightTrendCard(dStr);
        renderDailyCheckIn(dStr, ctx);
        renderHealthGuardrail(dStr);

        if (!_tabInitialized) {
            applyMobileTabView('today', { animate: false, scrollToTop: false });
        }
    }

    function openQuickLogSheet() {
        if (typeof window.openModalAnimated === 'function') {
            window.openModalAnimated('nfQuickLogSheet');
        } else {
            const sheet = document.getElementById('nfQuickLogSheet');
            if (sheet) {
                sheet.classList.remove('hidden');
                sheet.classList.add('modal-open');
                sheet.style.display = 'flex';
            }
        }
    }

    function closeQuickLogSheet() {
        if (typeof window.closeModalAnimated === 'function') {
            window.closeModalAnimated('nfQuickLogSheet');
        } else {
            const sheet = document.getElementById('nfQuickLogSheet');
            if (sheet) {
                sheet.classList.remove('modal-open');
                sheet.classList.add('hidden');
                sheet.style.display = 'none';
            }
        }
    }

    function closeQuickLogSheetOnBackdrop(e) {
        if (e && e.target && e.target.id === 'nfQuickLogSheet') {
            closeQuickLogSheet();
        }
    }

    function jumpToFoodSearch() {
        closeQuickLogSheet();
        setTimeout(() => {
            navigateHealthTab('food');
            const input = document.getElementById('foodSearchInput');
            if (input && typeof input.focus === 'function') {
                setTimeout(() => input.focus({ preventScroll: true }), 180);
            }
        }, 120);
    }

    function quickAddWaterFromSheet() {
        if (typeof window.adjustWater === 'function') {
            window.adjustWater(1);
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => {
            if (!_tabInitialized) applyMobileTabView('today', { animate: false, scrollToTop: false });
        }, { once: true });
    } else if (!_tabInitialized) {
        applyMobileTabView('today', { animate: false, scrollToTop: false });
    }

    // Export globals for inline HTML handlers & cross-module integration
    window.syncHealthNavAndHero = syncHealthNavAndHero;
    window.renderWeekDateStrip = renderWeekDateStrip;
    window.navigateHealthTab = navigateHealthTab;
    window.setMobileHealthTab = (tab, opts) => applyMobileTabView(tab, opts);
    window.getMobileHealthTab = () => _activeNavTab;
    window.openQuickLogSheet = openQuickLogSheet;
    window.closeQuickLogSheet = closeQuickLogSheet;
    window.closeQuickLogSheetOnBackdrop = closeQuickLogSheetOnBackdrop;
    window.jumpToFoodSearch = jumpToFoodSearch;
    window.quickAddWaterFromSheet = quickAddWaterFromSheet;
    window.computeWeightTrend7d = computeWeightTrend7d;
    window.setDailyHealthCheckIn = setDailyHealthCheckIn;
    window.computeDailyHealthScore = computeDailyHealthScore;
})();
