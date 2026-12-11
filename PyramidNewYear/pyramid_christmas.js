/* Перед изменениями в папке PyramidNewYear см. SEASONAL_THEME_RULES.md */
(function() {
    'use strict';

    const isTopWindow = window.top === window;
    const isSsoLogin = /^\/login\/pyrsso\/?$/.test(location.pathname);
    const isDepartmentPicker = location.pathname === '/department_container_entry.html';
    const isIdCard = /^\/ovzid\/fullcard\//.test(location.pathname);
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let pageGarland;
    let snow;
    let modalObserver;

    function createGarland(count) {
        const container = document.createElement('div');
        container.className = 'ny-element ny-garland-container';
        container.setAttribute('aria-hidden', 'true');
        for (let index = 0; index < count; index++) {
            const light = document.createElement('span');
            light.className = 'ny-bulb';
            container.append(light);
        }
        return container;
    }

    function createSnow(count, fullPage) {
        const container = document.createElement('div');
        container.className = 'ny-element ny-snow-container';
        container.setAttribute('aria-hidden', 'true');
        for (let index = 0; index < count; index++) {
            const flake = document.createElement('span');
            flake.className = 'snowflake';
            const duration = (fullPage ? 10 : 4) + Math.random() * 6;
            flake.style.left = `${100 * (index + Math.random()) / count}%`;
            flake.style.setProperty('--ny-size', `${2 + Math.random() * (fullPage ? 8 : 4)}px`);
            flake.style.setProperty('--ny-drift', `${24 - Math.random() * 48}px`);
            flake.style.animationDuration = `${duration}s`;
            flake.style.animationDelay = `${-Math.random() * duration}s`;
            if (index % 6 === 0) flake.textContent = '❄';
            container.append(flake);
        }
        return container;
    }

    function mountEffect(current, parent, create) {
        if (parent && current?.parentElement === parent) return current;
        current?.remove();
        if (!parent) return null;
        const next = create();
        parent.prepend(next);
        return next;
    }

    function updateEffects() {
        const body = document.body;
        if (!body) return;
        const isEnabled = (feature) => body.classList.contains('ny-active')
            && body.classList.contains(`ny-feature-${feature}-enabled`);
        const login = isTopWindow && isSsoLogin && isEnabled('login-page');
        const picker = isTopWindow && isDepartmentPicker && isEnabled('department-picker');
        const entry = login || picker;
        const header = isTopWindow && !isSsoLogin && !isDepartmentPicker
            ? body.querySelector('header:has(.topmenu)')
            : null;
        const surface = entry ? body : header;
        const garlandHost = picker ? body.querySelector('main') : surface;
        body.classList.toggle('ny-login-page', login);
        body.classList.toggle('ny-department-page', picker);
        body.classList.toggle('ny-id-card', isIdCard && isEnabled('chrome'));

        pageGarland = mountEffect(pageGarland, isEnabled('page-garland') ? garlandHost : null,
            () => createGarland(picker ? 16 : 32));
        snow = mountEffect(snow, isEnabled('snowfall') && !reducedMotion.matches ? surface : null,
            () => createSnow(entry ? 40 : 18, entry));

        if (isEnabled('modal-garland')) {
            if (!modalObserver) {
                const decorate = () => {
                    for (const titlebar of body.querySelectorAll('.ui-dialog-titlebar')) {
                        if (!titlebar.querySelector('.ny-garland-container')) titlebar.append(createGarland(7));
                    }
                };
                decorate();
                modalObserver = new MutationObserver(decorate);
                modalObserver.observe(body, { childList: true, subtree: true });
            }
        } else if (modalObserver) {
            modalObserver.disconnect();
            modalObserver = null;
            body.querySelectorAll('.ui-dialog-titlebar > .ny-garland-container').forEach((node) => node.remove());
        }
    }

    window.PYRAMID_THEME_SETTINGS.onChange(updateEffects);
    reducedMotion.addEventListener('change', updateEffects);
})();
