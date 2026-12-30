(function () {
    const STORAGE_KEY = 'solocast_state_v1';
    const SUBS_KEY = 'solocast_subscriptions_v1';
    const UPNEXT_KEY = 'solocast_upnext_v1';
    const PREFS_KEY = 'solocast_player_prefs_v1';
    const THEME_KEY = 'solocast_theme_v1';

    const SAVE_INTERVAL_MS = 2000;
    const MIN_SAVE_SECONDS = 5;
    const COMPLETE_RATIO = 0.98;
    const COMPLETE_REMAINING_SECONDS = 30;
    const SPEED_OPTIONS = [1, 1.25, 1.5, 2, 0.75];

    const appMain = document.getElementById('app-main');
    const navHome = document.getElementById('nav-home');
    const navUpNext = document.getElementById('nav-upnext');
    const navSettings = document.getElementById('nav-settings');
    const upnextBadge = document.getElementById('upnext-count');
    const toastEl = document.getElementById('toast');

    const playerBar = document.getElementById('player-bar');
    const player = document.getElementById('audio-player');
    const playerTitle = document.getElementById('player-title');
    const playerPodcast = document.getElementById('player-podcast');
    const playerCover = document.getElementById('player-cover');
    const playerCoverPlaceholder = document.getElementById('player-cover-placeholder');
    const playToggleBtn = document.getElementById('play-toggle-btn');
    const iconPlay = document.getElementById('icon-play');
    const iconPause = document.getElementById('icon-pause');
    const skipBackBtn = document.getElementById('skip-back-btn');
    const skipForwardBtn = document.getElementById('skip-forward-btn');
    const seekSlider = document.getElementById('seek-slider');
    const timeCurrentEl = document.getElementById('time-current');
    const timeDurationEl = document.getElementById('time-duration');
    const speedBtn = document.getElementById('speed-btn');
    const muteBtn = document.getElementById('mute-btn');
    const iconVolOn = document.getElementById('icon-vol-on');
    const iconVolOff = document.getElementById('icon-vol-off');
    const volumeSlider = document.getElementById('volume-slider');

    let currentView = document.body.dataset.view || 'home';
    let toastTimer = null;
    let navigationToken = 0;

    let currentEpisode = null;
    let currentEpisodeId = null;
    let pendingSeekTime = null;
    let isSeeking = false;
    let lastSaveTimestamp = 0;

    function readJson(key, fallback) {
        try {
            const raw = localStorage.getItem(key);
            if (!raw) {
                return fallback;
            }
            const parsed = JSON.parse(raw);
            return parsed ?? fallback;
        } catch (e) {
            return fallback;
        }
    }

    function writeJson(key, value) {
        try {
            localStorage.setItem(key, JSON.stringify(value));
        } catch (e) {
            // negeer opslagfouten (bijv. privémodus of vol geheugen)
        }
    }

    function showToast(message) {
        if (!toastEl) {
            return;
        }
        toastEl.textContent = message;
        toastEl.classList.add('visible');
        if (toastTimer) {
            clearTimeout(toastTimer);
        }
        toastTimer = setTimeout(() => {
            toastEl.classList.remove('visible');
        }, 2200);
    }

    function loadState() {
        const parsed = readJson(STORAGE_KEY, null);
        if (parsed && typeof parsed === 'object' && parsed.episodes && typeof parsed.episodes === 'object') {
            return parsed;
        }
        return { lastEpisodeId: null, lastEpisode: null, episodes: {} };
    }

    function loadQueue() {
        const parsed = readJson(UPNEXT_KEY, []);
        return Array.isArray(parsed) ? parsed.filter(item => item && item.id && item.audio) : [];
    }

    function loadPrefs() {
        const parsed = readJson(PREFS_KEY, {});
        return {
            speed: SPEED_OPTIONS.includes(Number(parsed.speed)) ? Number(parsed.speed) : 1,
            volume: Number.isFinite(Number(parsed.volume)) ? Math.min(1, Math.max(0, Number(parsed.volume))) : 1,
            muted: Boolean(parsed.muted),
        };
    }

    function formatTime(seconds) {
        const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
        const hours = Math.floor(total / 3600);
        const minutes = Math.floor((total % 3600) / 60);
        const secs = total % 60;
        const pad = n => String(n).padStart(2, '0');
        return hours > 0
            ? `${hours}:${pad(minutes)}:${pad(secs)}`
            : `${minutes}:${pad(secs)}`;
    }

    let state = loadState();
    let queue = loadQueue();
    let prefs = loadPrefs();

    function updateQueueBadge() {
        if (!upnextBadge) {
            return;
        }
        const count = queue.length;
        upnextBadge.textContent = String(count);
        upnextBadge.hidden = count === 0;
    }

    function isInQueue(id) {
        return queue.some(item => item.id === id);
    }

    function saveQueue() {
        writeJson(UPNEXT_KEY, queue);
        updateQueueBadge();
    }

    function episodeFromCard(card) {
        return {
            id: card.dataset.id,
            title: card.dataset.title || 'Onbekende aflevering',
            podcast: card.dataset.podcast || '',
            cover: card.dataset.cover || '',
            audio: card.dataset.audio || '',
            date: card.dataset.date || '',
            duration: card.dataset.duration || '',
        };
    }

    function addToQueue(episode) {
        if (!episode || !episode.id || !episode.audio || isInQueue(episode.id)) {
            return false;
        }
        queue.push(episode);
        saveQueue();
        return true;
    }

    function removeFromQueue(id) {
        const before = queue.length;
        queue = queue.filter(item => item.id !== id);
        if (queue.length !== before) {
            saveQueue();
            return true;
        }
        return false;
    }

    function moveInQueue(id, delta) {
        const idx = queue.findIndex(item => item.id === id);
        const target = idx + delta;
        if (idx < 0 || target < 0 || target >= queue.length) {
            return false;
        }
        const [item] = queue.splice(idx, 1);
        queue.splice(target, 0, item);
        saveQueue();
        return true;
    }

    function getEpisodeState(id) {
        return state.episodes[id] || { position: 0, duration: 0, played: false, updatedAt: 0 };
    }

    function applyPrefs() {
        player.playbackRate = prefs.speed;
        speedBtn.textContent = `${prefs.speed}x`;
        player.volume = prefs.volume;
        player.muted = prefs.muted;
        const displayVol = prefs.muted ? 0 : prefs.volume;
        volumeSlider.value = String(displayVol);
        volumeSlider.style.setProperty('--volume', `${displayVol * 100}%`);
        iconVolOn.style.display = (prefs.muted || prefs.volume === 0) ? 'none' : '';
        iconVolOff.style.display = (prefs.muted || prefs.volume === 0) ? '' : 'none';
    }

    function savePrefs() {
        writeJson(PREFS_KEY, prefs);
        applyPrefs();
    }

    function loadTheme() {
        try {
            return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark';
        } catch (e) {
            return 'dark';
        }
    }

    function applyTheme(theme) {
        if (theme === 'light') {
            document.documentElement.dataset.theme = 'light';
        } else {
            delete document.documentElement.dataset.theme;
        }
        try {
            localStorage.setItem(THEME_KEY, theme === 'light' ? 'light' : 'dark');
        } catch (e) {
            // negeer opslagfouten
        }
        document.querySelectorAll('[data-theme-option]').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.themeOption === theme);
        });
    }

    function updateHeaderNav() {
        if (navHome) {
            navHome.classList.toggle('active', currentView === 'home');
        }
        if (navUpNext) {
            navUpNext.classList.toggle('active', currentView === 'upnext');
        }
        if (navSettings) {
            navSettings.classList.toggle('active', currentView === 'settings');
        }
    }

    function updatePlayPauseUI() {
        const isPlaying = !player.paused && !player.ended;
        iconPlay.style.display = isPlaying ? 'none' : '';
        iconPause.style.display = isPlaying ? '' : 'none';
        playToggleBtn.setAttribute('aria-label', isPlaying ? 'Pauzeren' : 'Afspelen');

        document.querySelectorAll('.episode-card').forEach(card => {
            const btn = card.querySelector('.play-btn');
            const isThisPlaying = isPlaying && card.dataset.id === currentEpisodeId;
            if (btn) {
                btn.textContent = isThisPlaying ? '❚❚' : '▶';
                btn.setAttribute('aria-label', isThisPlaying ? 'Pauzeren' : 'Afspelen');
            }
            card.classList.toggle('active', card.dataset.id === currentEpisodeId);
        });
    }

    function updateSeekUI() {
        if (isSeeking) {
            return;
        }
        const duration = Number.isFinite(player.duration) && player.duration > 0
            ? player.duration
            : (currentEpisodeId ? (getEpisodeState(currentEpisodeId).duration || 0) : 0);
        const currentTime = Number.isFinite(player.currentTime) ? player.currentTime : 0;
        const pct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;

        seekSlider.value = String(pct);
        seekSlider.style.setProperty('--progress', `${pct}%`);
        timeCurrentEl.textContent = formatTime(currentTime);
        timeDurationEl.textContent = duration > 0 ? formatTime(duration) : '0:00';
    }

    function updateCardUI(card) {
        const id = card.dataset.id;
        const epState = getEpisodeState(id);
        const badge = card.querySelector('.status-badge');
        const fill = card.querySelector('.progress-fill');
        const playedBtn = card.querySelector('.played-btn');
        const queueBtn = card.querySelector('.queue-btn');

        card.classList.toggle('played', Boolean(epState.played));
        const inProgress = !epState.played && epState.position >= MIN_SAVE_SECONDS;
        card.classList.toggle('in-progress', inProgress);

        if (badge && fill) {
            if (epState.played) {
                badge.textContent = '• ✓ Gespeeld';
                fill.style.width = '100%';
            } else if (inProgress) {
                const posText = formatTime(epState.position);
                const totalText = epState.duration > 0 ? ` / ${formatTime(epState.duration)}` : '';
                badge.textContent = `• Verder vanaf ${posText}${totalText}`;
                const pct = epState.duration > 0
                    ? Math.min(100, (epState.position / epState.duration) * 100)
                    : 0;
                fill.style.width = `${pct}%`;
            } else {
                badge.textContent = '';
                fill.style.width = '0%';
            }
        }

        if (playedBtn) {
            playedBtn.title = epState.played ? 'Markeer als ongespeeld' : 'Markeer als gespeeld';
            playedBtn.setAttribute('aria-label', playedBtn.title);
        }

        if (queueBtn) {
            const queued = isInQueue(id);
            queueBtn.classList.toggle('in-queue', queued);
            queueBtn.textContent = queued ? '−' : '+';
            queueBtn.title = queued ? 'Verwijderen uit Up next' : 'Toevoegen aan Up next';
            queueBtn.setAttribute('aria-label', queueBtn.title);
        }
    }

    function refreshAllCards() {
        document.querySelectorAll('.episode-card').forEach(updateCardUI);
        updatePlayPauseUI();
    }

    function setPlayerHeader(episode) {
        playerTitle.textContent = episode.title || 'Kies een aflevering';
        playerPodcast.textContent = episode.podcast || '';
        if (episode.cover) {
            playerCover.src = episode.cover;
            playerCover.style.display = '';
            if (playerCoverPlaceholder) {
                playerCoverPlaceholder.style.display = 'none';
            }
        } else {
            playerCover.style.display = 'none';
            if (playerCoverPlaceholder) {
                playerCoverPlaceholder.style.display = '';
            }
        }
    }

    function saveCurrentProgress(force = false) {
        if (!currentEpisodeId) {
            return;
        }
        const now = Date.now();
        if (!force && now - lastSaveTimestamp < SAVE_INTERVAL_MS) {
            return;
        }
        if (pendingSeekTime !== null) {
            return;
        }

        const currentTime = Number.isFinite(player.currentTime) ? player.currentTime : 0;
        const duration = Number.isFinite(player.duration) && player.duration > 0 ? player.duration : 0;
        const existing = getEpisodeState(currentEpisodeId);

        const isNearEnd = duration > 0 && (
            currentTime / duration >= COMPLETE_RATIO ||
            duration - currentTime <= COMPLETE_REMAINING_SECONDS
        );

        if (isNearEnd) {
            state.episodes[currentEpisodeId] = {
                position: 0,
                duration: duration || existing.duration,
                played: true,
                updatedAt: now,
            };
        } else if (currentTime >= MIN_SAVE_SECONDS) {
            state.episodes[currentEpisodeId] = {
                position: currentTime,
                duration: duration || existing.duration,
                played: false,
                updatedAt: now,
            };
        } else if (existing.played) {
            return;
        } else {
            state.episodes[currentEpisodeId] = {
                position: 0,
                duration: duration || existing.duration,
                played: false,
                updatedAt: now,
            };
        }

        state.lastEpisodeId = currentEpisodeId;
        if (currentEpisode) {
            state.lastEpisode = currentEpisode;
        }
        lastSaveTimestamp = now;
        writeJson(STORAGE_KEY, state);

        document.querySelectorAll('.episode-card').forEach(card => {
            if (card.dataset.id === currentEpisodeId) {
                updateCardUI(card);
            }
        });
    }

    function playEpisode(episode, autoPlay = true) {
        if (!episode || !episode.id || !episode.audio) {
            return;
        }

        const epState = getEpisodeState(episode.id);
        if (currentEpisodeId && currentEpisodeId !== episode.id) {
            saveCurrentProgress(true);
        }

        currentEpisode = episode;
        currentEpisodeId = episode.id;
        state.lastEpisodeId = episode.id;
        state.lastEpisode = episode;
        writeJson(STORAGE_KEY, state);

        setPlayerHeader(episode);

        if (player.dataset.loadedId === episode.id) {
            if (autoPlay) {
                if (player.paused) {
                    player.play().catch(() => {});
                } else {
                    player.pause();
                }
            }
            updatePlayPauseUI();
            updateSeekUI();
            return;
        }

        const shouldResume = !epState.played && epState.position >= MIN_SAVE_SECONDS;
        pendingSeekTime = shouldResume ? epState.position : 0;
        player.dataset.loadedId = episode.id;
        player.src = episode.audio;
        player.playbackRate = prefs.speed;
        player.load();

        updatePlayPauseUI();
        updateSeekUI();

        if (autoPlay) {
            player.play().catch(() => {});
        }
    }

    function applyPendingSeek() {
        if (pendingSeekTime === null) {
            return;
        }
        const target = pendingSeekTime;
        pendingSeekTime = null;
        if (target > 0) {
            const maxSeek = Number.isFinite(player.duration) && player.duration > 5
                ? player.duration - 5
                : target;
            player.currentTime = Math.min(target, maxSeek);
        }
        updateSeekUI();
    }

    function togglePlayedById(id) {
        const existing = getEpisodeState(id);
        const nextPlayed = !existing.played;

        state.episodes[id] = {
            position: 0,
            duration: existing.duration || 0,
            played: nextPlayed,
            updatedAt: Date.now(),
        };
        writeJson(STORAGE_KEY, state);

        if (currentEpisodeId === id && nextPlayed) {
            currentEpisodeId = null;
            delete player.dataset.loadedId;
            if (!player.paused) {
                player.pause();
            }
        }
        refreshAllCards();
    }

    // Home-view initialiseren
    function initHomeView() {
        const form = document.getElementById('subscribe-form');
        const urlInput = document.getElementById('feed-url-input');
        const nameInput = document.getElementById('feed-name-input');
        const errorEl = document.getElementById('subscribe-error');
        const grid = document.getElementById('podcast-grid');

        let defaultUrlList = [];
        try {
            const raw = appMain ? appMain.dataset.defaultUrls : '[]';
            const parsed = JSON.parse(raw || '[]');
            if (Array.isArray(parsed)) {
                defaultUrlList = parsed;
            }
        } catch (e) {
            defaultUrlList = [];
        }
        const defaultUrls = new Set(defaultUrlList);

        function loadSubs() {
            const parsed = readJson(SUBS_KEY, []);
            return Array.isArray(parsed) ? parsed : [];
        }

        function saveSubs(subs) {
            writeJson(SUBS_KEY, subs);
        }

        function getHost(url) {
            try {
                return new URL(url).hostname;
            } catch (e) {
                return url;
            }
        }

        function createSubCard(sub) {
            const article = document.createElement('article');
            article.className = 'podcast-card custom-podcast-card';

            const link = document.createElement('a');
            link.className = 'podcast-link';
            link.href = '?feed=' + encodeURIComponent(sub.url);

            if (sub.cover) {
                const img = document.createElement('img');
                img.className = 'podcast-cover';
                img.src = sub.cover;
                img.alt = 'Cover';
                img.loading = 'lazy';
                link.appendChild(img);
            } else {
                const placeholder = document.createElement('div');
                placeholder.className = 'podcast-cover';
                const label = (sub.title || getHost(sub.url) || 'P').trim();
                placeholder.textContent = label.charAt(0).toUpperCase();
                link.appendChild(placeholder);
            }

            const meta = document.createElement('div');
            meta.className = 'podcast-meta';

            const name = document.createElement('div');
            name.className = 'podcast-name';
            name.textContent = sub.title || getHost(sub.url);

            const source = document.createElement('div');
            source.className = 'podcast-source';
            source.textContent = getHost(sub.url);

            const badge = document.createElement('span');
            badge.className = 'podcast-badge';
            badge.textContent = 'Geabonneerd';

            meta.appendChild(name);
            meta.appendChild(source);
            meta.appendChild(badge);
            link.appendChild(meta);

            const removeBtn = document.createElement('button');
            removeBtn.type = 'button';
            removeBtn.className = 'remove-feed-btn';
            removeBtn.title = 'Abonnement verwijderen';
            removeBtn.setAttribute('aria-label', 'Abonnement verwijderen');
            removeBtn.textContent = '×';
            removeBtn.addEventListener('click', (event) => {
                event.preventDefault();
                event.stopPropagation();
                saveSubs(loadSubs().filter(item => item.url !== sub.url));
                article.remove();
            });

            article.appendChild(link);
            article.appendChild(removeBtn);
            return article;
        }

        if (grid) {
            grid.querySelectorAll('.custom-podcast-card').forEach(el => el.remove());
            loadSubs().forEach(sub => {
                if (sub && sub.url && !defaultUrls.has(sub.url)) {
                    grid.appendChild(createSubCard(sub));
                }
            });
        }

        if (form) {
            form.addEventListener('submit', (event) => {
                event.preventDefault();
                errorEl.textContent = '';

                const rawUrl = urlInput.value.trim();
                const rawName = nameInput.value.trim();

                let parsed;
                try {
                    parsed = new URL(rawUrl);
                } catch (e) {
                    errorEl.textContent = 'Voer een geldige RSS-feed URL in (bijv. https://...).';
                    return;
                }

                if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
                    errorEl.textContent = 'Alleen http:// en https:// URL’s worden ondersteund.';
                    return;
                }

                const normalizedUrl = parsed.toString();
                if (!defaultUrls.has(normalizedUrl)) {
                    const subs = loadSubs();
                    const existingIndex = subs.findIndex(item => item.url === normalizedUrl);
                    const entry = {
                        url: normalizedUrl,
                        title: rawName || parsed.hostname,
                        cover: existingIndex >= 0 ? (subs[existingIndex].cover || '') : '',
                    };
                    if (existingIndex >= 0) {
                        subs[existingIndex] = entry;
                    } else {
                        subs.push(entry);
                    }
                    saveSubs(subs);
                }

                navigateTo('?feed=' + encodeURIComponent(normalizedUrl));
            });
        }
    }

    // Feed-view initialiseren
    function initFeedView() {
        const feedUrl = appMain ? (appMain.dataset.feedUrl || '') : '';
        const feedTitle = appMain ? (appMain.dataset.feedTitle || '') : '';
        const feedCover = appMain ? (appMain.dataset.feedCover || '') : '';

        if (feedUrl) {
            const subs = readJson(SUBS_KEY, []);
            if (Array.isArray(subs)) {
                const idx = subs.findIndex(item => item && item.url === feedUrl);
                if (idx >= 0) {
                    if (feedTitle) subs[idx].title = feedTitle;
                    if (feedCover) subs[idx].cover = feedCover;
                    writeJson(SUBS_KEY, subs);
                }
            }
        }

        document.querySelectorAll('.episode-card').forEach(card => {
            updateCardUI(card);
            card.addEventListener('click', () => playEpisode(episodeFromCard(card), true));

            const playedBtn = card.querySelector('.played-btn');
            if (playedBtn) {
                playedBtn.addEventListener('click', (event) => {
                    event.stopPropagation();
                    togglePlayedById(card.dataset.id);
                });
            }

            const queueBtn = card.querySelector('.queue-btn');
            if (queueBtn) {
                queueBtn.addEventListener('click', (event) => {
                    event.stopPropagation();
                    const ep = episodeFromCard(card);
                    if (isInQueue(ep.id)) {
                        removeFromQueue(ep.id);
                        showToast('Verwijderd uit Up next');
                    } else {
                        addToQueue(ep);
                        showToast('Toegevoegd aan Up next');
                    }
                    updateCardUI(card);
                });
            }
        });

        updatePlayPauseUI();
    }

    // Up next-view renderen
    function renderUpNextView() {
        const listEl = document.getElementById('upnext-list');
        const emptyEl = document.getElementById('upnext-empty');
        const subtitleEl = document.getElementById('upnext-subtitle');
        const clearBtn = document.getElementById('clear-upnext-btn');

        if (!listEl || !emptyEl) {
            return;
        }

        listEl.innerHTML = '';
        const count = queue.length;

        if (subtitleEl) {
            subtitleEl.textContent = count === 1
                ? '1 aflevering in je wachtrij'
                : `${count} afleveringen in je wachtrij`;
        }
        if (clearBtn) {
            clearBtn.hidden = count === 0;
        }
        emptyEl.hidden = count > 0;
        listEl.hidden = count === 0;

        queue.forEach((ep, index) => {
            const card = document.createElement('div');
            card.className = 'episode-card';
            card.dataset.id = ep.id;
            card.dataset.title = ep.title;
            card.dataset.podcast = ep.podcast;
            card.dataset.cover = ep.cover;
            card.dataset.audio = ep.audio;
            card.dataset.date = ep.date || '';
            card.dataset.duration = ep.duration || '';

            if (ep.cover) {
                const img = document.createElement('img');
                img.src = ep.cover;
                img.alt = 'Cover';
                img.loading = 'lazy';
                card.appendChild(img);
            } else {
                const fallback = document.createElement('div');
                fallback.className = 'episode-cover-fallback';
                fallback.textContent = (ep.title || 'P').trim().charAt(0).toUpperCase();
                card.appendChild(fallback);
            }

            const info = document.createElement('div');
            info.className = 'episode-info';

            const title = document.createElement('div');
            title.className = 'episode-title';
            title.textContent = ep.title;

            const meta = document.createElement('div');
            meta.className = 'episode-meta';
            const metaParts = [ep.podcast, ep.date, ep.duration].filter(Boolean);
            const metaText = document.createElement('span');
            metaText.textContent = metaParts.join(' • ');
            const badge = document.createElement('span');
            badge.className = 'status-badge';
            meta.appendChild(metaText);
            meta.appendChild(badge);

            const track = document.createElement('div');
            track.className = 'progress-track';
            const fill = document.createElement('div');
            fill.className = 'progress-fill';
            track.appendChild(fill);

            info.appendChild(title);
            info.appendChild(meta);
            info.appendChild(track);
            card.appendChild(info);

            const actions = document.createElement('div');
            actions.className = 'card-actions';

            const upBtn = document.createElement('button');
            upBtn.type = 'button';
            upBtn.className = 'icon-action-btn';
            upBtn.textContent = '↑';
            upBtn.title = 'Omhoog verplaatsen';
            upBtn.setAttribute('aria-label', 'Omhoog verplaatsen');
            upBtn.disabled = index === 0;
            upBtn.addEventListener('click', (event) => {
                event.stopPropagation();
                if (moveInQueue(ep.id, -1)) {
                    renderUpNextView();
                }
            });

            const downBtn = document.createElement('button');
            downBtn.type = 'button';
            downBtn.className = 'icon-action-btn';
            downBtn.textContent = '↓';
            downBtn.title = 'Omlaag verplaatsen';
            downBtn.setAttribute('aria-label', 'Omlaag verplaatsen');
            downBtn.disabled = index === queue.length - 1;
            downBtn.addEventListener('click', (event) => {
                event.stopPropagation();
                if (moveInQueue(ep.id, 1)) {
                    renderUpNextView();
                }
            });

            const removeBtn = document.createElement('button');
            removeBtn.type = 'button';
            removeBtn.className = 'icon-action-btn remove-queue-btn';
            removeBtn.textContent = '×';
            removeBtn.title = 'Verwijderen uit Up next';
            removeBtn.setAttribute('aria-label', 'Verwijderen uit Up next');
            removeBtn.addEventListener('click', (event) => {
                event.stopPropagation();
                if (removeFromQueue(ep.id)) {
                    showToast('Verwijderd uit Up next');
                    renderUpNextView();
                }
            });

            const playBtn = document.createElement('button');
            playBtn.type = 'button';
            playBtn.className = 'play-btn';
            playBtn.textContent = '▶';
            playBtn.setAttribute('aria-label', 'Afspelen');

            actions.appendChild(upBtn);
            actions.appendChild(downBtn);
            actions.appendChild(removeBtn);
            actions.appendChild(playBtn);
            card.appendChild(actions);

            card.addEventListener('click', () => playEpisode(ep, true));
            updateCardUI(card);
            listEl.appendChild(card);
        });

        updatePlayPauseUI();
    }

    function initUpNextView() {
        const clearBtn = document.getElementById('clear-upnext-btn');
        if (clearBtn) {
            clearBtn.addEventListener('click', () => {
                queue = [];
                saveQueue();
                renderUpNextView();
                showToast('Up next geleegd');
            });
        }
        renderUpNextView();
    }

    function initSettingsView() {
        const activeTheme = loadTheme();
        document.querySelectorAll('[data-theme-option]').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.themeOption === activeTheme);
            btn.addEventListener('click', () => {
                const nextTheme = btn.dataset.themeOption === 'light' ? 'light' : 'dark';
                applyTheme(nextTheme);
                showToast(nextTheme === 'light' ? 'Licht thema geactiveerd' : 'Donker thema geactiveerd');
            });
        });

        function syncSpeedButtons() {
            document.querySelectorAll('[data-speed-option]').forEach(btn => {
                btn.classList.toggle('active', Number(btn.dataset.speedOption) === prefs.speed);
            });
        }

        syncSpeedButtons();
        document.querySelectorAll('[data-speed-option]').forEach(btn => {
            btn.addEventListener('click', () => {
                const speed = Number(btn.dataset.speedOption);
                if (SPEED_OPTIONS.includes(speed)) {
                    prefs.speed = speed;
                    savePrefs();
                    syncSpeedButtons();
                    showToast(`Afspeelsnelheid: ${speed}x`);
                }
            });
        });
    }

    function initCurrentView() {
        updateHeaderNav();
        updateQueueBadge();
        if (currentView === 'home') {
            initHomeView();
        } else if (currentView === 'upnext') {
            initUpNextView();
        } else if (currentView === 'settings') {
            initSettingsView();
        } else {
            initFeedView();
        }
    }

    // SPA-navigatie zodat audio altijd blijft doorspelen tussen pagina's
    function isInternalAppLink(link) {
        if (!link || link.target === '_blank' || link.hasAttribute('download')) {
            return false;
        }
        let target;
        try {
            target = new URL(link.href, window.location.href);
        } catch (e) {
            return false;
        }
        if (target.origin !== window.location.origin) {
            return false;
        }
        return target.pathname === window.location.pathname
            || target.pathname.endsWith('/index.php')
            || target.pathname.endsWith('/');
    }

    async function navigateTo(rawUrl, push = true) {
        if (!appMain) {
            window.location.href = rawUrl;
            return;
        }

        const targetUrl = new URL(rawUrl, window.location.href).href;
        const token = ++navigationToken;
        appMain.classList.add('is-loading');

        try {
            const response = await fetch(targetUrl, {
                headers: { 'X-Requested-With': 'fetch' },
                cache: 'no-store',
            });
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
            }

            const html = await response.text();
            if (token !== navigationToken) {
                return;
            }

            const doc = new DOMParser().parseFromString(html, 'text/html');
            const nextMain = doc.getElementById('app-main');
            if (!nextMain) {
                throw new Error('Onverwachte pagina-inhoud');
            }

            // Vervang alleen <main>, de spelerbalk en <audio> blijven onaangeraakt
            appMain.innerHTML = nextMain.innerHTML;
            Array.from(appMain.attributes).forEach(attr => {
                if (attr.name.startsWith('data-')) {
                    appMain.removeAttribute(attr.name);
                }
            });
            Array.from(nextMain.attributes).forEach(attr => {
                if (attr.name.startsWith('data-')) {
                    appMain.setAttribute(attr.name, attr.value);
                }
            });

            currentView = doc.body.dataset.view || nextMain.dataset.view || 'home';
            document.body.dataset.view = currentView;
            document.body.className = doc.body.className || `${currentView}-view`;
            document.title = doc.title || document.title;

            if (push && targetUrl !== window.location.href) {
                history.pushState({ url: targetUrl }, '', targetUrl);
            }

            initCurrentView();
            window.scrollTo({ top: 0, behavior: 'auto' });
        } catch (err) {
            if (token === navigationToken) {
                showToast('Kon pagina niet laden. Audio speelt gewoon door.');
            }
        } finally {
            if (token === navigationToken) {
                appMain.classList.remove('is-loading');
            }
        }
    }

    document.addEventListener('click', (event) => {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
            return;
        }
        const link = event.target.closest('a[href]');
        if (!link || !isInternalAppLink(link)) {
            return;
        }
        event.preventDefault();
        navigateTo(link.href, true);
    });

    window.addEventListener('popstate', () => {
        navigateTo(window.location.href, false);
    });

    // Custom player controls
    applyPrefs();

    playToggleBtn.addEventListener('click', () => {
        if (!currentEpisode) {
            const firstQueued = queue[0];
            if (firstQueued) {
                playEpisode(firstQueued, true);
                return;
            }
            const firstCard = document.querySelector('.episode-card');
            if (firstCard) {
                playEpisode(episodeFromCard(firstCard), true);
                return;
            }
            showToast('Kies eerst een podcastaflevering.');
            return;
        }
        if (!player.dataset.loadedId) {
            playEpisode(currentEpisode, true);
            return;
        }
        if (player.paused) {
            player.play().catch(() => {});
        } else {
            player.pause();
        }
    });

    skipBackBtn.addEventListener('click', () => {
        if (!player.dataset.loadedId) {
            return;
        }
        player.currentTime = Math.max(0, (player.currentTime || 0) - 15);
        updateSeekUI();
        saveCurrentProgress(true);
    });

    skipForwardBtn.addEventListener('click', () => {
        if (!player.dataset.loadedId) {
            return;
        }
        const duration = Number.isFinite(player.duration) && player.duration > 0 ? player.duration : Infinity;
        player.currentTime = Math.min(duration, (player.currentTime || 0) + 30);
        updateSeekUI();
        saveCurrentProgress(true);
    });

    seekSlider.addEventListener('input', () => {
        isSeeking = true;
        const pct = Number(seekSlider.value);
        seekSlider.style.setProperty('--progress', `${pct}%`);
        if (Number.isFinite(player.duration) && player.duration > 0) {
            timeCurrentEl.textContent = formatTime((pct / 100) * player.duration);
        }
    });

    seekSlider.addEventListener('change', () => {
        const pct = Number(seekSlider.value);
        if (Number.isFinite(player.duration) && player.duration > 0) {
            player.currentTime = (pct / 100) * player.duration;
        }
        isSeeking = false;
        updateSeekUI();
        saveCurrentProgress(true);
    });

    speedBtn.addEventListener('click', () => {
        const idx = SPEED_OPTIONS.indexOf(prefs.speed);
        prefs.speed = SPEED_OPTIONS[(idx + 1) % SPEED_OPTIONS.length];
        savePrefs();
        document.querySelectorAll('[data-speed-option]').forEach(btn => {
            btn.classList.toggle('active', Number(btn.dataset.speedOption) === prefs.speed);
        });
    });

    muteBtn.addEventListener('click', () => {
        prefs.muted = !prefs.muted;
        savePrefs();
    });

    volumeSlider.addEventListener('input', () => {
        const val = Number(volumeSlider.value);
        prefs.volume = Math.min(1, Math.max(0, val));
        prefs.muted = val === 0;
        savePrefs();
    });

    document.addEventListener('keydown', (event) => {
        const tag = (event.target && event.target.tagName) ? event.target.tagName.toLowerCase() : '';
        if (tag === 'input' || tag === 'textarea' || tag === 'button' || tag === 'a') {
            return;
        }
        if (event.code === 'Space') {
            event.preventDefault();
            playToggleBtn.click();
        }
    });

    // Audio events
    player.addEventListener('loadedmetadata', () => {
        applyPendingSeek();
        updateSeekUI();
    });
    player.addEventListener('durationchange', updateSeekUI);
    player.addEventListener('timeupdate', () => {
        updateSeekUI();
        saveCurrentProgress(false);
    });
    player.addEventListener('play', updatePlayPauseUI);
    player.addEventListener('pause', () => {
        updatePlayPauseUI();
        saveCurrentProgress(true);
    });
    player.addEventListener('seeked', () => {
        updateSeekUI();
        saveCurrentProgress(true);
    });
    player.addEventListener('ended', () => {
        const finishedId = currentEpisodeId;
        if (!finishedId) {
            return;
        }

        const existing = getEpisodeState(finishedId);
        state.episodes[finishedId] = {
            position: 0,
            duration: Number.isFinite(player.duration) ? player.duration : existing.duration,
            played: true,
            updatedAt: Date.now(),
        };
        writeJson(STORAGE_KEY, state);

        // Verwijder afgelopen aflevering uit Up next en start automatisch de volgende
        const wasInQueue = removeFromQueue(finishedId);
        if (currentView === 'upnext') {
            renderUpNextView();
        } else {
            refreshAllCards();
        }

        if (queue.length > 0 && (wasInQueue || currentView === 'upnext')) {
            playEpisode(queue[0], true);
            showToast(`Volgende: ${queue[0].title}`);
        } else {
            updatePlayPauseUI();
            updateSeekUI();
        }
    });

    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
            saveCurrentProgress(true);
        }
    });
    window.addEventListener('beforeunload', () => saveCurrentProgress(true));

    // Initialisatie van de huidige pagina
    history.replaceState({ url: window.location.href }, '', window.location.href);
    initCurrentView();

    // Herstel laatst actieve aflevering in de altijd zichtbare spelerbalk (zonder autoplay)
    if (state.lastEpisode && state.lastEpisode.audio) {
        playEpisode(state.lastEpisode, false);
    } else if (currentView === 'feed' && state.lastEpisodeId) {
        const matchingCard = Array.from(document.querySelectorAll('.episode-card'))
            .find(card => card.dataset.id === state.lastEpisodeId);
        if (matchingCard) {
            playEpisode(episodeFromCard(matchingCard), false);
        }
    } else if (queue.length > 0) {
        playEpisode(queue[0], false);
    } else {
        updatePlayPauseUI();
        updateSeekUI();
    }

    if (playerBar) {
        playerBar.hidden = false;
    }
})();
