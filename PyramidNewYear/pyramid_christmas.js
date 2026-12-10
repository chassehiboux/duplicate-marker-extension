/* Перед изменениями в папке PyramidNewYear см. SEASONAL_THEME_RULES.md */
(function() {
    'use strict';

    const isSsoLogin = /^\/login\/pyrsso\/?$/.test(location.pathname);
    let pageGarland;
    let snowContainer;
    let snowTimer;
    let modalObserver;

    function createGarlandElement(count = 30) {
        const container = document.createElement('div');
        container.className = 'ny-element ny-garland-container';
        const wire = document.createElement('div');
        wire.className = 'ny-wire';
        container.appendChild(wire);
        for (let i = 0; i < count; i++) {
            const bulb = document.createElement('div');
            bulb.className = 'ny-bulb';
            container.appendChild(bulb);
        }
        return container;
    }

    function addSnowflake() {
        const flake = document.createElement('span');
        flake.textContent = '❄';
        flake.className = 'snowflake';
        const startLeft = Math.random() * window.innerWidth;
        const duration = Math.random() * 5 + 7;
        const size = Math.random() * 25 + 15;
        flake.style.left = `${startLeft}px`;
        flake.style.fontSize = `${size}px`;
        flake.style.animation = `fall ${duration}s linear forwards`;
        snowContainer.appendChild(flake);
        setTimeout(() => flake.remove(), duration * 1000);
    }

    function decorateModal(modal) {
        const titlebar = modal.querySelector('.ui-dialog-titlebar');
        if (titlebar && !titlebar.querySelector('.ny-garland-container')) {
            titlebar.prepend(createGarlandElement(35));
        }
    }

    function updateEffects() {
        const body = document.body;
        const isEnabled = (feature) => body.classList.contains('ny-active')
            && body.classList.contains(`ny-feature-${feature}-enabled`);
        const useWinterLogin = isSsoLogin && isEnabled('login-page');
        body.classList.toggle('ny-login-page', useWinterLogin);
        if (!useWinterLogin && isEnabled('page-garland')) {
            if (!pageGarland) {
                pageGarland = createGarlandElement(40);
                body.prepend(pageGarland);
            }
        } else {
            pageGarland?.remove();
            pageGarland = null;
        }
        if (!useWinterLogin && isEnabled('snowfall')) {
            if (!snowContainer) {
                snowContainer = document.createElement('div');
                snowContainer.className = 'ny-element ny-snow-container';
                snowContainer.setAttribute('aria-hidden', 'true');
                body.append(snowContainer);
                snowTimer = setInterval(addSnowflake, 300);
            }
        } else if (snowContainer) {
            clearInterval(snowTimer);
            snowContainer.remove();
            snowContainer = null;
        }
        if (isEnabled('modal-garland')) {
            if (!modalObserver) {
                const decorate = () => document.querySelectorAll('.ui-dialog').forEach(decorateModal);
                decorate();
                modalObserver = new MutationObserver(decorate);
                modalObserver.observe(body, { childList: true, subtree: true });
            }
        } else if (modalObserver) {
            modalObserver.disconnect();
            modalObserver = null;
            document.querySelectorAll('.ui-dialog-titlebar > .ny-garland-container').forEach((node) => node.remove());
        }
    }

    window.PYRAMID_THEME_SETTINGS.onChange(updateEffects);
})();
