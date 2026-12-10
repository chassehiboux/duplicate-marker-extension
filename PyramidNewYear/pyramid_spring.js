/* Перед изменениями в папке PyramidNewYear см. SEASONAL_THEME_RULES.md */
(function() {
    'use strict';

    if (window.top !== window) return;
    const THEME_CLASS = 'spring-active';
    const MODAL_THEME_CLASS = 'spring-card-modal';
    let petalLayer = null;
    let petalIntervalId = null;
    let modalObserver = null;

    function getThemeConfig() {
        const spring = window.PYRAMID_THEME_CONFIG.spring;
        return {
            maxPetals: Math.max(0, Math.floor(spring.maxPetals)),
            spawnIntervalMs: Math.max(120, Math.floor(spring.spawnIntervalMs))
        };
    }

    function ensurePetalLayer() {
        if (!document.body) return null;
        if (petalLayer instanceof HTMLElement && document.body.contains(petalLayer)) {
            return petalLayer;
        }

        const existing = document.querySelector('.spring-petal-layer');
        if (existing instanceof HTMLElement) {
            petalLayer = existing;
            return petalLayer;
        }

        petalLayer = document.createElement('div');
        petalLayer.className = 'spring-element spring-petal-layer';
        document.body.appendChild(petalLayer);
        return petalLayer;
    }

    function spawnPetal() {
        const body = document.body;
        if (!body || !body.classList.contains(THEME_CLASS)) return;
        if (!body.classList.contains('spring-feature-petals-enabled')) return;

        const config = getThemeConfig();
        if (config.maxPetals <= 0) return;

        const layer = ensurePetalLayer();
        if (!(layer instanceof HTMLElement)) return;
        if (layer.children.length >= config.maxPetals) return;

        const petal = document.createElement('span');
        petal.className = 'spring-element spring-petal';
        const left = Math.random() * Math.max(window.innerWidth, 320);
        const size = 10 + Math.random() * 10;
        const duration = 7 + Math.random() * 8;
        const drift = -140 + Math.random() * 280;

        petal.style.left = `${left}px`;
        petal.style.width = `${size}px`;
        petal.style.height = `${Math.max(6, size * 0.66)}px`;
        petal.style.animationDuration = `${duration}s`;
        petal.style.setProperty('--spring-petal-drift', `${drift}px`);

        layer.appendChild(petal);
        setTimeout(() => petal.remove(), Math.ceil(duration * 1000));
    }

    function syncModalIframeThemes() {
        const body = document.body;
        if (!body) return;
        const enabled = body.classList.contains(THEME_CLASS);

        document.querySelectorAll('.ui-dialog').forEach((modalNode) => {
            if (!(modalNode instanceof HTMLElement)) return;
            const hasIframe = !!modalNode.querySelector('iframe');
            modalNode.classList.toggle(MODAL_THEME_CLASS, enabled && hasIframe);
        });
    }

    function observeModalIframes() {
        if (!document.body) return;
        if (modalObserver) {
            modalObserver.disconnect();
            modalObserver = null;
        }

        modalObserver = new MutationObserver((mutations) => {
            for (const mutation of mutations) {
                for (const node of mutation.addedNodes) {
                    if (!(node instanceof HTMLElement)) continue;
                    if (node.matches('.ui-dialog') || node.querySelector('.ui-dialog')) {
                        syncModalIframeThemes();
                        return;
                    }
                }
            }
        });

        modalObserver.observe(document.body, { childList: true, subtree: true });
    }

    function updateEffects() {
        const body = document.body;
        const active = body.classList.contains(THEME_CLASS);
        if (active && !modalObserver) observeModalIframes();
        if (!active && modalObserver) {
            modalObserver.disconnect();
            modalObserver = null;
        }
        syncModalIframeThemes();
        const petalsEnabled = active && body.classList.contains('spring-feature-petals-enabled');
        if (petalsEnabled && petalIntervalId === null) {
            petalIntervalId = setInterval(spawnPetal, getThemeConfig().spawnIntervalMs);
        } else if (!petalsEnabled && petalIntervalId !== null) {
            clearInterval(petalIntervalId);
            petalIntervalId = null;
            petalLayer?.remove();
            petalLayer = null;
        }
    }

    window.PYRAMID_THEME_SETTINGS.onChange(updateEffects);
})();
