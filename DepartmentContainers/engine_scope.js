'use strict';

(() => {
    const hosts = Object.freeze(Object.keys(globalThis.DupDepartmentCatalog.colors));
    const allowedHosts = new Set(hosts);
    const matches = Object.freeze(hosts.map((host) => 'https://' + host + '/*'));
    const requestFilters = Object.freeze(hosts.flatMap((host) => ['https', 'wss'].map((scheme) => '|' + scheme + '://' + host + '/')));

    function accepts(value) {
        try {
            const url = new URL(value);
            return (url.protocol === 'https:' || url.protocol === 'wss:') &&
                !url.port && !url.username && !url.password && allowedHosts.has(url.hostname);
        } catch {
            return false;
        }
    }

    globalThis.DupDepartmentEngineScope = Object.freeze({ hosts, matches, requestFilters, accepts });
})();
