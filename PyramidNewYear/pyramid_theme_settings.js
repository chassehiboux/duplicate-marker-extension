/* Перед изменениями в папке PyramidNewYear см. SEASONAL_THEME_RULES.md */
(function() {
    'use strict';

    const CACHE_KEY = 'dup_global_settings_cache_v1';
    const PERSONAL_KEY = 'dup_season_disabled_in_tab';
    const SCREENSHOT_CLASS = 'dup-ext-screenshot-mode';
    const IS_TOP_WINDOW = window.top === window;

    const FEATURE_CLASS_MAP = Object.freeze({
        spring: Object.freeze({
            petals: 'spring-feature-petals-enabled',
            chromeDecor: 'spring-feature-chrome-enabled',
            titleIcons: 'spring-feature-title-icons-enabled',
            dialogFrame: 'spring-feature-dialog-frame-enabled',
            gridFrame: 'spring-feature-grid-frame-enabled',
            gridHeader: 'spring-feature-grid-header-enabled',
            cardModalTheme: 'spring-feature-card-modal-enabled',
            cardTabs: 'spring-feature-card-tabs-enabled',
            headerBackground: 'spring-feature-header-background-enabled',
            headerButtons: 'spring-feature-header-buttons-enabled',
            dropdown: 'spring-feature-dropdown-enabled',
            pager: 'spring-feature-pager-enabled'
        }),
        newYear: Object.freeze({
            pageGarland: 'ny-feature-page-garland-enabled',
            modalGarland: 'ny-feature-modal-garland-enabled',
            snowfall: 'ny-feature-snowfall-enabled',
            chromeDecor: 'ny-feature-chrome-enabled',
            titleIcons: 'ny-feature-title-icons-enabled',
            titleButtons: 'ny-feature-title-buttons-enabled',
            tabs: 'ny-feature-tabs-enabled',
            modalGlow: 'ny-feature-modal-glow-enabled',
            loginPage: 'ny-feature-login-page-enabled',
            departmentPicker: 'ny-feature-department-picker-enabled'
        })
    });

    const FEATURE_SECTIONS = Object.freeze([
        Object.freeze({
            themeKey: 'spring',
            title: 'Весенняя тема',
            items: Object.freeze([
                Object.freeze({
                    key: 'petals',
                    label: 'Падающие лепестки',
                    description: 'Анимированные лепестки поверх страницы.'
                }),
                Object.freeze({
                    key: 'chromeDecor',
                    label: 'Оформление заголовков таблиц и окон',
                    description: 'Градиенты и цвета шапок таблиц, вкладок и диалогов.'
                }),
                Object.freeze({
                    key: 'titleIcons',
                    label: 'Значки в заголовках',
                    description: 'Цветы и веточки возле названий таблиц и окон.'
                }),
                Object.freeze({
                    key: 'dialogFrame',
                    label: 'Свечение и скругление модальных окон',
                    description: 'Мягкая рамка и тень у обычных модалок.'
                }),
                Object.freeze({
                    key: 'gridFrame',
                    label: 'Рамка таблицы',
                    description: 'Оформление верхней части грида.'
                }),
                Object.freeze({
                    key: 'gridHeader',
                    label: 'Шапка столбцов и фильтров',
                    description: 'Оформление заголовков колонок и полей фильтрации в гриде.'
                }),
                Object.freeze({
                    key: 'cardModalTheme',
                    label: 'Фон и кнопки карточки',
                    description: 'Оформление модалки с iframe, включая фон, рамки и action-кнопки.'
                }),
                Object.freeze({
                    key: 'cardTabs',
                    label: 'Вкладки и аккордеоны внутри карточки',
                    description: 'Оформление табов и секций в карточке.'
                }),
                Object.freeze({
                    key: 'headerBackground',
                    label: 'Фон и анимация шапки',
                    description: 'Весенний фон верхней панели.'
                }),
                Object.freeze({
                    key: 'headerButtons',
                    label: 'Кнопки в шапке',
                    description: 'Стили основных кнопок в верхнем меню.'
                }),
                Object.freeze({
                    key: 'dropdown',
                    label: 'Выпадающие меню',
                    description: 'Оформление выпадающих списков в шапке.'
                }),
                Object.freeze({
                    key: 'pager',
                    label: 'Панель пагинации',
                    description: 'Оформление пагинатора таблицы.'
                })
            ])
        }),
        Object.freeze({
            themeKey: 'newYear',
            title: 'Новогодняя тема',
            items: Object.freeze([
                Object.freeze({
                    key: 'pageGarland',
                    label: 'Гирлянда вверху страницы',
                    description: 'Мерцающие огни над меню, формой входа и выбором департамента.'
                }),
                Object.freeze({
                    key: 'modalGarland',
                    label: 'Гирлянды в модальных окнах',
                    description: 'Гирлянды в шапках модалок.'
                }),
                Object.freeze({
                    key: 'snowfall',
                    label: 'Снегопад',
                    description: 'Снег в шапке и на фоне экрана входа и выбора департамента.'
                }),
                Object.freeze({
                    key: 'chromeDecor',
                    label: 'Оформление меню, таблиц и окон',
                    description: 'Зимняя палитра меню, шапок таблиц, панелей фильтров и окон.'
                }),
                Object.freeze({
                    key: 'titleIcons',
                    label: 'Праздничные значки в заголовках',
                    description: 'Снежинка рядом с названием таблицы или окна.'
                }),
                Object.freeze({
                    key: 'titleButtons',
                    label: 'Кнопки в заголовках таблиц и окон',
                    description: 'Стили ссылок и кнопок внутри заголовков.'
                }),
                Object.freeze({
                    key: 'tabs',
                    label: 'Оформление вкладок',
                    description: 'Новогодние цвета для вкладок.'
                }),
                Object.freeze({
                    key: 'modalGlow',
                    label: 'Свечение модальных окон',
                    description: 'Мягкий световой акцент при открытии окна.'
                }),
                Object.freeze({
                    key: 'loginPage',
                    label: 'Страница единого входа',
                    description: 'Зимний фон, панель с логотипом и кнопка «Войти».'
                }),
                Object.freeze({
                    key: 'departmentPicker',
                    label: 'Выбор департамента',
                    description: 'Зимний фон и оформление кнопок выбора департамента.'
                })
            ])
        })
    ]);

    function buildDefaultSettings() {
        const config = window.PYRAMID_THEME_CONFIG || {};
        const springConfig = config.spring || {};
        const springFeatures = springConfig.features || {};
        const newYearConfig = config.newYear || {};
        const newYearFeatures = newYearConfig.features || {};

        return {
            spring: {
                petals: springConfig.petalsEnabled !== false,
                chromeDecor: springFeatures.chromeDecorEnabled !== false,
                titleIcons: springFeatures.titleIconsEnabled !== false,
                dialogFrame: springFeatures.dialogFrameEnabled !== false,
                gridFrame: springFeatures.gridFrameEnabled !== false,
                gridHeader: springFeatures.gridHeaderEnabled !== false,
                cardModalTheme: springFeatures.cardModalThemeEnabled !== false,
                cardTabs: springFeatures.cardTabsEnabled !== false,
                headerBackground: springFeatures.headerBackgroundEnabled !== false,
                headerButtons: springFeatures.headerButtonsEnabled !== false,
                dropdown: springFeatures.dropdownEnabled !== false,
                pager: springFeatures.pagerEnabled !== false
            },
            newYear: {
                pageGarland: newYearFeatures.pageGarlandEnabled !== false,
                modalGarland: newYearFeatures.modalGarlandEnabled !== false,
                snowfall: newYearFeatures.snowfallEnabled !== false,
                chromeDecor: newYearFeatures.chromeDecorEnabled !== false,
                titleIcons: newYearFeatures.titleIconsEnabled !== false,
                titleButtons: newYearFeatures.titleButtonsEnabled !== false,
                tabs: newYearFeatures.tabsEnabled !== false,
                modalGlow: newYearFeatures.modalGlowEnabled !== false,
                loginPage: newYearFeatures.loginPageEnabled !== false,
                departmentPicker: newYearFeatures.departmentPickerEnabled !== false
            }
        };
    }

    function normalizeSettings(inputValue) {
        const defaults = buildDefaultSettings();
        const input = inputValue && typeof inputValue === 'object' ? inputValue : {};
        const normalized = {};

        FEATURE_SECTIONS.forEach((section) => {
            const themeDefaults = defaults[section.themeKey] || {};
            const themeInput = input[section.themeKey] && typeof input[section.themeKey] === 'object'
                ? input[section.themeKey]
                : {};
            const themeResult = {};

            section.items.forEach((item) => {
                themeResult[item.key] = typeof themeInput[item.key] === 'boolean'
                    ? themeInput[item.key]
                    : themeDefaults[item.key] !== false;
            });

            normalized[section.themeKey] = themeResult;
        });

        return normalized;
    }

    const listeners = new Set();
    let snapshot = {};
    let controls;
    let disabledSeason;
    try {
        disabledSeason = sessionStorage.getItem(PERSONAL_KEY);
    } catch {
        disabledSeason = null;
    }

    function render() {
        const body = document.body;
        if (!body) return;
        const season = snapshot.season?.value || {};
        const active = ['spring', 'newYear'].includes(season.active) ? season.active : 'off';
        const visible = !document.documentElement.classList.contains(SCREENSHOT_CLASS)
            && (season.showSwitch === false || disabledSeason !== active);
        const features = normalizeSettings({ spring: snapshot.spring?.value, newYear: snapshot.newYear?.value });
        for (const [theme, classes] of Object.entries(FEATURE_CLASS_MAP)) {
            for (const [feature, className] of Object.entries(classes)) {
                body.classList.toggle(className, features[theme][feature]);
            }
        }
        body.classList.toggle('spring-active', active === 'spring' && visible);
        body.classList.toggle('spring-variant-a', active === 'spring' && visible);
        body.classList.toggle('ny-active', active === 'newYear' && visible);
        if (IS_TOP_WINDOW) renderHeader(active, season, visible);
        for (const listener of listeners) listener();
    }

    function renderHeader(active, season, visible) {
        const header = document.querySelector('header div[style*="align-items:center"], header div[style*="align-items: center"]');
        if (!header) return;
        if (!controls) {
            const host = document.createElement('div');
            host.id = 'pyramid-seasonal-theme-settings-launcher';
            host.className = 'seasonal-theme-settings-header-item seasonal-theme-settings-element';
            const label = document.createElement('label');
            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.setAttribute('role', 'switch');
            const caption = document.createElement('span');
            const track = document.createElement('span');
            track.className = 'seasonal-theme-switch-track';
            track.setAttribute('aria-hidden', 'true');
            label.append(caption, checkbox, track);
            const gear = document.createElement('button');
            gear.type = 'button';
            gear.className = 'seasonal-theme-settings-launcher';
            gear.textContent = '⚙';
            gear.title = 'Настройки сезонного оформления';
            gear.setAttribute('aria-label', gear.title);
            gear.addEventListener('click', () => {
                window.dispatchEvent(new CustomEvent('dup-open-season-settings', { detail: snapshot.season?.value?.active }));
            });
            checkbox.addEventListener('change', () => {
                disabledSeason = checkbox.checked ? null : snapshot.season?.value?.active;
                try {
                    if (disabledSeason) sessionStorage.setItem(PERSONAL_KEY, disabledSeason);
                    else sessionStorage.removeItem(PERSONAL_KEY);
                } catch {
                    // При заблокированном хранилище состояние действует до перезагрузки.
                }
                render();
            });
            host.append(label, gear);
            controls = { host, label, checkbox, caption, gear };
        }
        const { host, label, checkbox, caption, gear } = controls;
        const showSwitch = active !== 'off' && season.showSwitch !== false;
        const showSettings = active !== 'off' && season.showSettings !== false;
        host.hidden = !showSwitch && !showSettings;
        label.hidden = !showSwitch;
        gear.hidden = !showSettings;
        checkbox.checked = visible;
        caption.textContent = active === 'spring' ? 'Весна' : 'Новый год';
        const dataMartSwitch = header.querySelector('#dmartSwicher');
        const dataMartItem = Array.from(header.children).find((item) => item.contains(dataMartSwitch));
        if (dataMartItem) {
            if (host.nextElementSibling !== dataMartItem) header.insertBefore(host, dataMartItem);
        } else if (host.parentElement !== header) {
            header.append(host);
        }
    }

    window.PYRAMID_THEME_SETTINGS = {
        FEATURE_SECTIONS,
        getDefaultSettings: buildDefaultSettings,
        onChange(listener) {
            listeners.add(listener);
            if (document.body) listener();
        }
    };

    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local' || !changes[CACHE_KEY]) return;
        snapshot = changes[CACHE_KEY].newValue || {};
        render();
    });
    chrome.storage.local.get(CACHE_KEY, (stored) => {
        snapshot = stored?.[CACHE_KEY] || {};
        render();
    });
    window.addEventListener('storage', (event) => {
        if (event.key !== PERSONAL_KEY && event.key !== null) return;
        disabledSeason = event.newValue;
        render();
    });
    const screenshotObserver = new MutationObserver(render);
    const start = () => {
        screenshotObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
        render();
    };
    if (document.body) start();
    else document.addEventListener('DOMContentLoaded', start, { once: true });
    if (IS_TOP_WINDOW) window.addEventListener('load', render, { once: true });
})();
