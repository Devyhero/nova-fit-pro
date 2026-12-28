/**
 * NovaFit Pro - Health-First Hero, 7-Day Date Strip & Mobile Bottom Nav
 * Standalone module (keeps app.js slim and isolates layout/nav logic).
 */
(function () {
    'use strict';

    const THAI_SHORT_DAYS = ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'];
    const STICKY_HEADER_OFFSET = 76;
    let _activeNavTab = 'today';
    let _scrollSpyBound = false;
    let _scrollSpyTicking = false;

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

        // Default window: last 7 days ending today.
        // If selected date is outside that window, center around selected date.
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

    function syncHealthNavAndHero(ctx) {
        if (!ctx || typeof ctx !== 'object') return;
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

        renderWeekDateStrip(dStr);
        bindScrollSpy();
    }

    function setBottomNavActive(tabId) {
        _activeNavTab = tabId;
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

    function navigateHealthTab(tabId) {
        if (tabId === 'profile') {
            if (typeof window.openProfileSettingsModal === 'function') {
                window.openProfileSettingsModal();
            }
            return;
        }

        setBottomNavActive(tabId);

        if (tabId === 'today') {
            window.scrollTo({ top: 0, behavior: 'smooth' });
        } else if (tabId === 'meals') {
            expandSectionIfCollapsed('section_meals');
            scrollToCardWithOffset('card_meals');
        } else if (tabId === 'health') {
            expandSectionIfCollapsed('section_analytics');
            scrollToCardWithOffset('card_analytics');
        }
    }

    function bindScrollSpy() {
        if (_scrollSpyBound || typeof window === 'undefined') return;
        _scrollSpyBound = true;

        window.addEventListener('scroll', () => {
            if (window.innerWidth >= 1024 || _scrollSpyTicking) return;
            _scrollSpyTicking = true;
            requestAnimationFrame(() => {
                _scrollSpyTicking = false;
                const mealsEl = document.getElementById('card_meals');
                const analyticsEl = document.getElementById('card_analytics');
                const probeY = STICKY_HEADER_OFFSET + 140;

                let nextTab = 'today';
                if (analyticsEl && analyticsEl.getBoundingClientRect().top <= probeY) {
                    nextTab = 'health';
                } else if (mealsEl && mealsEl.getBoundingClientRect().top <= probeY) {
                    nextTab = 'meals';
                }

                if (nextTab !== _activeNavTab) {
                    setBottomNavActive(nextTab);
                }
            });
        }, { passive: true });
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
            scrollToCardWithOffset('card_food_search');
            const input = document.getElementById('foodSearchInput');
            if (input && typeof input.focus === 'function') {
                setTimeout(() => input.focus({ preventScroll: true }), 260);
            }
        }, 120);
    }

    function quickAddWaterFromSheet() {
        if (typeof window.adjustWater === 'function') {
            window.adjustWater(1);
        }
    }

    // Export globals for inline HTML handlers & cross-module integration
    window.syncHealthNavAndHero = syncHealthNavAndHero;
    window.renderWeekDateStrip = renderWeekDateStrip;
    window.navigateHealthTab = navigateHealthTab;
    window.openQuickLogSheet = openQuickLogSheet;
    window.closeQuickLogSheet = closeQuickLogSheet;
    window.closeQuickLogSheetOnBackdrop = closeQuickLogSheetOnBackdrop;
    window.jumpToFoodSearch = jumpToFoodSearch;
    window.quickAddWaterFromSheet = quickAddWaterFromSheet;
})();
