(function () {
    try {
        var raw = localStorage.getItem('theme-preference');
        var savedTheme =
            raw === 'light' || raw === 'dark' || raw === 'system' ? raw : 'system';
        var isDark = false;
        if (savedTheme === 'dark') {
            isDark = true;
        } else if (savedTheme === 'system') {
            isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
        }
        if (!isDark) {
            document.documentElement.setAttribute('data-theme', 'light');
        }
    } catch {
        // Ignore storage errors under strict privacy settings
    }
})();
