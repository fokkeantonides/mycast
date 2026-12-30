<?php
$appName = "MyCast";
$cacheTtl = 1800; // 30 minuten cache
$maxEpisodes = 50; // Aantal nieuwste afleveringen (0 = allemaal)

// Standaard podcasts (selectie-opties op Home)
$defaultFeeds = [
    'gdjb' => [
        'id' => 'gdjb',
        'title' => 'Global DJ Broadcast',
        'url' => 'https://feed.podbean.com/gdjb/feed.xml',
    ],
    'colorcast' => [
        'id' => 'colorcast',
        'title' => 'Colorcast Radio',
        'url' => 'https://syndicast.co.uk/distribution/show/rss/colorcast-2',
    ],
];

function getFeedCachePath(string $url): string {
    return rtrim(sys_get_temp_dir(), DIRECTORY_SEPARATOR)
        . DIRECTORY_SEPARATOR . 'solocast_feed_' . md5($url) . '.xml';
}

function isPublicIp(string $ip): bool {
    return filter_var(
        $ip,
        FILTER_VALIDATE_IP,
        FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE
    ) !== false;
}

function validateFeedUrl(string $url): ?string {
    $url = trim($url);
    if ($url === '' || filter_var($url, FILTER_VALIDATE_URL) === false) {
        return 'Voer een geldige HTTP- of HTTPS-URL in.';
    }

    $parts = parse_url($url);
    $scheme = strtolower($parts['scheme'] ?? '');
    $host = $parts['host'] ?? '';

    if (!in_array($scheme, ['http', 'https'], true) || $host === '') {
        return 'Alleen http:// en https:// RSS-feeds zijn toegestaan.';
    }

    $cleanHost = trim($host, '[]');
    if (filter_var($cleanHost, FILTER_VALIDATE_IP) !== false) {
        if (!isPublicIp($cleanHost)) {
            return 'Deze feed-URL is niet toegestaan.';
        }
    } else {
        $ips = [];
        $records = @dns_get_record($cleanHost, DNS_A | DNS_AAAA);
        if (is_array($records)) {
            foreach ($records as $record) {
                if (!empty($record['ip'])) {
                    $ips[] = $record['ip'];
                }
                if (!empty($record['ipv6'])) {
                    $ips[] = $record['ipv6'];
                }
            }
        }
        if (empty($ips)) {
            $resolved = @gethostbynamel($cleanHost);
            if (is_array($resolved)) {
                $ips = $resolved;
            }
        }
        foreach ($ips as $ip) {
            if (!isPublicIp($ip)) {
                return 'Deze feed-URL is niet toegestaan.';
            }
        }
    }

    return null;
}

function formatDuration(string $raw): string {
    $raw = trim($raw);
    if ($raw === '') {
        return '';
    }

    if (ctype_digit($raw)) {
        $total = (int)$raw;
        $hours = intdiv($total, 3600);
        $minutes = intdiv($total % 3600, 60);
        $seconds = $total % 60;
        if ($hours > 0) {
            return sprintf('%d:%02d:%02d', $hours, $minutes, $seconds);
        }
        return sprintf('%d:%02d', $minutes, $seconds);
    }

    return $raw;
}

function formatDutchDate(string $pubDate): string {
    $timestamp = strtotime($pubDate);
    if ($timestamp === false) {
        return trim($pubDate);
    }

    $months = [
        1 => 'jan', 2 => 'feb', 3 => 'mrt', 4 => 'apr',
        5 => 'mei', 6 => 'jun', 7 => 'jul', 8 => 'aug',
        9 => 'sep', 10 => 'okt', 11 => 'nov', 12 => 'dec'
    ];
    $day = date('j', $timestamp);
    $month = $months[(int)date('n', $timestamp)] ?? date('M', $timestamp);
    $year = date('Y', $timestamp);

    return "{$day} {$month} {$year}";
}

function extractChannelMeta(string $xml): array {
    libxml_use_internal_errors(true);
    $rss = simplexml_load_string($xml, 'SimpleXMLElement', LIBXML_NOCDATA);
    libxml_clear_errors();

    if ($rss === false || !isset($rss->channel)) {
        return ['title' => '', 'cover' => ''];
    }

    $itunesNs = 'http://www.itunes.com/dtds/podcast-1.0.dtd';
    $channel = $rss->channel;
    $title = trim((string)$channel->title);
    $cover = '';

    $channelItunes = $channel->children($itunesNs);
    if (isset($channelItunes->image)) {
        $attrs = $channelItunes->image->attributes();
        if (isset($attrs['href'])) {
            $cover = trim((string)$attrs['href']);
        }
    }
    if ($cover === '' && isset($channel->image->url)) {
        $cover = trim((string)$channel->image->url);
    }

    return ['title' => $title, 'cover' => $cover];
}

function fetchFeedXml(string $url, int $cacheTtl, bool $forceRefresh): array {
    $cacheFile = getFeedCachePath($url);

    $hasCache = is_file($cacheFile) && filesize($cacheFile) > 0;
    if (!$forceRefresh && $hasCache && (time() - filemtime($cacheFile) < $cacheTtl)) {
        $cached = @file_get_contents($cacheFile);
        if ($cached !== false && $cached !== '') {
            return ['xml' => $cached, 'error' => null, 'fromCache' => true];
        }
    }

    $xml = false;
    $error = null;

    if (function_exists('curl_init')) {
        $ch = curl_init($url);
        $options = [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_FOLLOWLOCATION => true,
            CURLOPT_MAXREDIRS => 5,
            CURLOPT_CONNECTTIMEOUT => 10,
            CURLOPT_TIMEOUT => 20,
            CURLOPT_USERAGENT => 'SoloCast-PHP/1.0',
            CURLOPT_SSL_VERIFYPEER => true,
        ];
        if (defined('CURLPROTO_HTTP') && defined('CURLPROTO_HTTPS')) {
            $options[CURLOPT_PROTOCOLS] = CURLPROTO_HTTP | CURLPROTO_HTTPS;
            $options[CURLOPT_REDIR_PROTOCOLS] = CURLPROTO_HTTP | CURLPROTO_HTTPS;
        }
        curl_setopt_array($ch, $options);
        $result = curl_exec($ch);
        $httpCode = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $curlError = curl_error($ch);
        curl_close($ch);

        if ($result !== false && $httpCode >= 200 && $httpCode < 300 && trim($result) !== '') {
            $xml = $result;
        } else {
            $error = $curlError !== ''
                ? "Kon feed niet ophalen ({$curlError})."
                : "Kon feed niet ophalen (HTTP {$httpCode}).";
        }
    } else {
        $context = stream_context_create([
            'http' => [
                'timeout' => 20,
                'user_agent' => 'SoloCast-PHP/1.0',
            ]
        ]);
        $result = @file_get_contents($url, false, $context);
        if ($result !== false && trim($result) !== '') {
            $xml = $result;
        } else {
            $error = "Kon feed niet ophalen.";
        }
    }

    if ($xml !== false) {
        @file_put_contents($cacheFile, $xml, LOCK_EX);
        return ['xml' => $xml, 'error' => null, 'fromCache' => false];
    }

    if ($hasCache) {
        $cached = @file_get_contents($cacheFile);
        if ($cached !== false && $cached !== '') {
            return ['xml' => $cached, 'error' => $error . ' Laatst opgeslagen versie wordt getoond.', 'fromCache' => true];
        }
    }

    return ['xml' => null, 'error' => $error ?? 'Kon feed niet laden.', 'fromCache' => false];
}

function loadPodcastFeed(string $url, string $fallbackTitle, int $cacheTtl, int $maxEpisodes, bool $forceRefresh): array {
    $urlError = validateFeedUrl($url);
    if ($urlError !== null) {
        return [
            'title' => $fallbackTitle !== '' ? $fallbackTitle : 'Podcast',
            'cover' => '',
            'episodes' => [],
            'error' => $urlError,
        ];
    }

    $fetch = fetchFeedXml($url, $cacheTtl, $forceRefresh);
    $result = [
        'title' => $fallbackTitle !== '' ? $fallbackTitle : 'Podcast',
        'cover' => '',
        'episodes' => [],
        'error' => $fetch['error'],
    ];

    if ($fetch['xml'] === null) {
        return $result;
    }

    libxml_use_internal_errors(true);
    $rss = simplexml_load_string($fetch['xml'], 'SimpleXMLElement', LIBXML_NOCDATA);
    libxml_clear_errors();

    if ($rss === false || !isset($rss->channel)) {
        $result['error'] = 'De RSS-feed kon niet worden gelezen (ongeldige XML).';
        return $result;
    }

    $itunesNs = 'http://www.itunes.com/dtds/podcast-1.0.dtd';
    $channel = $rss->channel;
    $channelTitle = trim((string)$channel->title);
    if ($channelTitle !== '') {
        $result['title'] = $channelTitle;
    }

    $channelItunes = $channel->children($itunesNs);
    $channelCover = '';
    if (isset($channelItunes->image)) {
        $attrs = $channelItunes->image->attributes();
        if (isset($attrs['href'])) {
            $channelCover = trim((string)$attrs['href']);
        }
    }
    if ($channelCover === '' && isset($channel->image->url)) {
        $channelCover = trim((string)$channel->image->url);
    }
    $result['cover'] = $channelCover;

    foreach ($channel->item as $item) {
        $enclosure = $item->enclosure;
        $audioUrl = '';
        if (isset($enclosure)) {
            $encAttrs = $enclosure->attributes();
            if (isset($encAttrs['url'])) {
                $audioUrl = trim((string)$encAttrs['url']);
            }
        }
        if ($audioUrl === '') {
            continue;
        }

        $itunes = $item->children($itunesNs);
        $title = trim((string)$item->title);
        $pubDateRaw = trim((string)$item->pubDate);
        $guid = trim((string)$item->guid);
        $id = $guid !== '' ? $guid : $audioUrl;
        if ($id === '') {
            $id = md5($title . $pubDateRaw);
        }

        $podcastName = trim((string)($itunes->author ?? ''));
        if ($podcastName === '') {
            $podcastName = $result['title'];
        }

        $cover = $channelCover;
        if (isset($itunes->image)) {
            $imgAttrs = $itunes->image->attributes();
            if (isset($imgAttrs['href']) && trim((string)$imgAttrs['href']) !== '') {
                $cover = trim((string)$imgAttrs['href']);
            }
        }

        $duration = formatDuration((string)($itunes->duration ?? ''));

        $result['episodes'][] = [
            'id' => $id,
            'podcast' => $podcastName,
            'title' => $title !== '' ? $title : 'Onbekende aflevering',
            'duration' => $duration,
            'date' => formatDutchDate($pubDateRaw),
            'cover' => $cover,
            'audio' => $audioUrl,
        ];

        if ($maxEpisodes > 0 && count($result['episodes']) >= $maxEpisodes) {
            break;
        }
    }

    return $result;
}

function refreshAllFeeds(array $defaultFeeds, int $cacheTtl): array {
    $cacheDir = rtrim(sys_get_temp_dir(), DIRECTORY_SEPARATOR);
    $files = @glob($cacheDir . DIRECTORY_SEPARATOR . 'solocast_feed_*.xml');
    if (is_array($files)) {
        foreach ($files as $file) {
            if (is_file($file)) {
                @unlink($file);
            }
        }
    }

    $errors = [];
    foreach ($defaultFeeds as $preset) {
        $fetch = fetchFeedXml($preset['url'], $cacheTtl, true);
        if ($fetch['error'] !== null) {
            $errors[] = "{$preset['title']}: {$fetch['error']}";
        }
    }

    if (!empty($errors)) {
        return [
            'ok' => false,
            'message' => 'Niet alle feeds konden worden vernieuwd: ' . implode(' ', $errors),
        ];
    }

    return [
        'ok' => true,
        'message' => 'Alle podcast-feeds zijn vernieuwd (' . date('H:i:s') . ').',
    ];
}

// Route bepalen: home, upnext, settings of feed
$requestedView = isset($_GET['view']) ? trim((string)$_GET['view']) : '';
$selectedPresetKey = isset($_GET['podcast']) ? trim((string)$_GET['podcast']) : '';
$selectedCustomUrl = isset($_GET['feed']) ? trim((string)$_GET['feed']) : '';
$forceRefresh = isset($_GET['refresh']) && $_GET['refresh'] === '1';
$refreshAll = isset($_GET['refresh_all']) && $_GET['refresh_all'] === '1';

$view = 'home';
$activeFeedUrl = '';
$activeFallbackTitle = '';
$refreshStatus = null;

if ($requestedView === 'upnext') {
    $view = 'upnext';
} elseif ($requestedView === 'settings') {
    $view = 'settings';
} elseif ($selectedPresetKey !== '' && isset($defaultFeeds[$selectedPresetKey])) {
    $view = 'feed';
    $activeFeedUrl = $defaultFeeds[$selectedPresetKey]['url'];
    $activeFallbackTitle = $defaultFeeds[$selectedPresetKey]['title'];
} elseif ($selectedCustomUrl !== '') {
    $view = 'feed';
    $activeFeedUrl = $selectedCustomUrl;
    $activeFallbackTitle = parse_url($selectedCustomUrl, PHP_URL_HOST) ?: 'Podcast';
}

$defaultFeedCards = [];
$podcastTitle = $appName;
$podcastCover = '';
$episodes = [];
$feedError = null;
$initialCover = '';

if ($view === 'home') {
    foreach ($defaultFeeds as $key => $preset) {
        $cover = '';
        $title = $preset['title'];
        $cacheFile = getFeedCachePath($preset['url']);
        if (is_file($cacheFile) && filesize($cacheFile) > 0) {
            $cachedXml = @file_get_contents($cacheFile);
            if ($cachedXml !== false && $cachedXml !== '') {
                $meta = extractChannelMeta($cachedXml);
                if ($meta['title'] !== '') {
                    $title = $meta['title'];
                }
                $cover = $meta['cover'];
            }
        }
        $defaultFeedCards[] = [
            'id' => $key,
            'title' => $title,
            'url' => $preset['url'],
            'href' => '?podcast=' . rawurlencode($key),
            'cover' => $cover,
            'host' => parse_url($preset['url'], PHP_URL_HOST) ?: $preset['url'],
        ];
    }
    $pageTitle = "{$appName} — Podcasts";
} elseif ($view === 'upnext') {
    $pageTitle = "{$appName} — Up next";
} elseif ($view === 'settings') {
    if ($refreshAll) {
        $refreshStatus = refreshAllFeeds($defaultFeeds, $cacheTtl);
    }
    $pageTitle = "{$appName} — Instellingen";
} else {
    $feed = loadPodcastFeed($activeFeedUrl, $activeFallbackTitle, $cacheTtl, $maxEpisodes, $forceRefresh);
    $podcastTitle = $feed['title'];
    $podcastCover = $feed['cover'];
    $episodes = $feed['episodes'];
    $feedError = $feed['error'];
    $initialCover = $episodes[0]['cover'] ?? $podcastCover;
    $pageTitle = "{$appName} — {$podcastTitle}";
}
?>
<!DOCTYPE html>
<html lang="nl">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title><?= htmlspecialchars($pageTitle) ?></title>
    <script>
        (function () {
            try {
                if (localStorage.getItem('solocast_theme_v1') === 'light') {
                    document.documentElement.dataset.theme = 'light';
                }
            } catch (e) {}
        })();
    </script>
    <link rel="stylesheet" href="styles.css">
</head>
<body class="<?= htmlspecialchars($view . '-view') ?>" data-view="<?= htmlspecialchars($view) ?>">

    <header>
        <a class="brand" href="index.php">
            <span class="logo-dot"></span>
            <h1><?= htmlspecialchars($appName) ?></h1>
        </a>
        <nav class="header-actions" aria-label="Hoofdnavigatie">
            <a id="nav-home" class="nav-btn <?= $view === 'home' ? 'active' : '' ?>" href="index.php">⌂ Home</a>
            <a id="nav-upnext" class="nav-btn <?= $view === 'upnext' ? 'active' : '' ?>" href="?view=upnext">
                ☰ Up next
                <span id="upnext-count" class="count-badge" hidden>0</span>
            </a>
            <a id="nav-settings" class="nav-btn icon-nav-btn <?= $view === 'settings' ? 'active' : '' ?>" href="?view=settings" title="Instellingen" aria-label="Instellingen">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="3"/>
                    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>
                </svg>
            </a>
        </nav>
    </header>

    <?php if ($view === 'home'): ?>
        <main id="app-main"
              data-view="home"
              data-default-urls="<?= htmlspecialchars(json_encode(array_values(array_map(fn($f) => $f['url'], $defaultFeeds)), JSON_UNESCAPED_SLASHES), ENT_QUOTES, 'UTF-8') ?>">
            <h2>Abonneren op een RSS-feed</h2>
            <section class="subscribe-card">
                <form id="subscribe-form" class="subscribe-form" novalidate>
                    <input type="url" id="feed-url-input" placeholder="https://voorbeeld.nl/feed.xml" required>
                    <input type="text" id="feed-name-input" class="name-input" placeholder="Naam (optioneel)">
                    <button type="submit" class="primary-btn">Abonneren</button>
                </form>
                <div id="subscribe-error" class="form-error" role="alert"></div>
            </section>

            <h2 class="section-heading">Jouw podcasts</h2>
            <div id="podcast-grid" class="podcast-grid">
                <?php foreach ($defaultFeedCards as $card): ?>
                    <article class="podcast-card" data-default-url="<?= htmlspecialchars($card['url'], ENT_QUOTES, 'UTF-8') ?>">
                        <a class="podcast-link" href="<?= htmlspecialchars($card['href'], ENT_QUOTES, 'UTF-8') ?>">
                            <?php if ($card['cover'] !== ''): ?>
                                <img class="podcast-cover" src="<?= htmlspecialchars($card['cover'], ENT_QUOTES, 'UTF-8') ?>" alt="Cover" loading="lazy">
                            <?php else: ?>
                                <div class="podcast-cover"><?= htmlspecialchars(strtoupper(substr($card['title'], 0, 1))) ?></div>
                            <?php endif; ?>
                            <div class="podcast-meta">
                                <div class="podcast-name"><?= htmlspecialchars($card['title']) ?></div>
                                <div class="podcast-source"><?= htmlspecialchars($card['host']) ?></div>
                                <span class="podcast-badge">Standaard</span>
                            </div>
                        </a>
                    </article>
                <?php endforeach; ?>
            </div>
        </main>
    <?php elseif ($view === 'upnext'): ?>
        <main id="app-main" data-view="upnext">
            <div class="feed-header">
                <div class="feed-header-main">
                    <div>
                        <h2>Up next</h2>
                        <div class="feed-subtitle" id="upnext-subtitle">0 afleveringen in je wachtrij</div>
                    </div>
                </div>
                <button type="button" id="clear-upnext-btn" class="nav-btn" hidden>Lijst legen</button>
            </div>

            <div id="upnext-empty" class="empty-state" hidden>
                <p>Je Up next-lijst is leeg. Klik bij een aflevering op <strong>+</strong> om die toe te voegen.</p>
                <a class="nav-btn" href="index.php">⌂ Naar Home</a>
            </div>
            <div id="upnext-list" class="episode-list" hidden></div>
        </main>
    <?php elseif ($view === 'settings'): ?>
        <main id="app-main" data-view="settings">
            <div class="feed-header">
                <div class="feed-header-main">
                    <div>
                        <h2>Instellingen</h2>
                        <div class="feed-subtitle">Weergave, afspelen en feeds</div>
                    </div>
                </div>
            </div>

            <?php if ($refreshStatus !== null): ?>
                <div class="notice <?= $refreshStatus['ok'] ? 'success' : '' ?>"><?= htmlspecialchars($refreshStatus['message']) ?></div>
            <?php endif; ?>

            <div class="settings-list">
                <section class="settings-card">
                    <div class="settings-info">
                        <h3>Thema</h3>
                        <p>Kies tussen het donkere of lichte thema.</p>
                    </div>
                    <div class="segmented-control" role="group" aria-label="Thema kiezen">
                        <button type="button" class="option-btn" data-theme-option="dark">Donker</button>
                        <button type="button" class="option-btn" data-theme-option="light">Licht</button>
                    </div>
                </section>

                <section class="settings-card">
                    <div class="settings-info">
                        <h3>Standaard afspeelsnelheid</h3>
                        <p>Wordt direct toegepast op de audiospeler.</p>
                    </div>
                    <div class="segmented-control" role="group" aria-label="Afspeelsnelheid kiezen">
                        <button type="button" class="option-btn" data-speed-option="0.75">0.75x</button>
                        <button type="button" class="option-btn" data-speed-option="1">1x</button>
                        <button type="button" class="option-btn" data-speed-option="1.25">1.25x</button>
                        <button type="button" class="option-btn" data-speed-option="1.5">1.5x</button>
                        <button type="button" class="option-btn" data-speed-option="2">2x</button>
                    </div>
                </section>

                <section class="settings-card">
                    <div class="settings-info">
                        <h3>Feeds vernieuwen</h3>
                        <p>Leeg de cache en haal de nieuwste afleveringen op voor al je podcasts.</p>
                    </div>
                    <a class="primary-btn" href="?view=settings&amp;refresh_all=1">↻ Vernieuwen</a>
                </section>
            </div>
        </main>
    <?php else: ?>
        <main id="app-main"
              data-view="feed"
              data-feed-url="<?= htmlspecialchars($activeFeedUrl, ENT_QUOTES, 'UTF-8') ?>"
              data-feed-title="<?= htmlspecialchars($podcastTitle, ENT_QUOTES, 'UTF-8') ?>"
              data-feed-cover="<?= htmlspecialchars($podcastCover, ENT_QUOTES, 'UTF-8') ?>">
            <div class="feed-header">
                <div class="feed-header-main">
                    <?php if ($podcastCover !== ''): ?>
                        <img src="<?= htmlspecialchars($podcastCover, ENT_QUOTES, 'UTF-8') ?>" alt="Cover">
                    <?php endif; ?>
                    <div>
                        <h2><?= htmlspecialchars($podcastTitle) ?></h2>
                        <div class="feed-subtitle">Laatste afleveringen</div>
                    </div>
                </div>
            </div>

            <?php if ($feedError !== null): ?>
                <div class="notice"><?= htmlspecialchars($feedError) ?></div>
            <?php endif; ?>

            <?php if (empty($episodes)): ?>
                <div class="empty-state">Geen afleveringen gevonden in de RSS-feed.</div>
            <?php else: ?>
                <div class="episode-list">
                    <?php foreach ($episodes as $ep): ?>
                        <div class="episode-card"
                             data-id="<?= htmlspecialchars($ep['id'], ENT_QUOTES, 'UTF-8') ?>"
                             data-title="<?= htmlspecialchars($ep['title'], ENT_QUOTES, 'UTF-8') ?>"
                             data-podcast="<?= htmlspecialchars($ep['podcast'], ENT_QUOTES, 'UTF-8') ?>"
                             data-cover="<?= htmlspecialchars($ep['cover'], ENT_QUOTES, 'UTF-8') ?>"
                             data-audio="<?= htmlspecialchars($ep['audio'], ENT_QUOTES, 'UTF-8') ?>"
                             data-date="<?= htmlspecialchars($ep['date'], ENT_QUOTES, 'UTF-8') ?>"
                             data-duration="<?= htmlspecialchars($ep['duration'], ENT_QUOTES, 'UTF-8') ?>">
                            <?php if ($ep['cover'] !== ''): ?>
                                <img src="<?= htmlspecialchars($ep['cover'], ENT_QUOTES, 'UTF-8') ?>" alt="Cover" loading="lazy">
                            <?php else: ?>
                                <div class="episode-cover-fallback"><?= htmlspecialchars(strtoupper(substr($ep['title'], 0, 1))) ?></div>
                            <?php endif; ?>
                            <div class="episode-info">
                                <div class="episode-title"><?= htmlspecialchars($ep['title']) ?></div>
                                <div class="episode-meta">
                                    <span>
                                        <?= htmlspecialchars($ep['podcast']) ?>
                                        <?php if ($ep['date'] !== ''): ?> • <?= htmlspecialchars($ep['date']) ?><?php endif; ?>
                                        <?php if ($ep['duration'] !== ''): ?> • <?= htmlspecialchars($ep['duration']) ?><?php endif; ?>
                                    </span>
                                    <span class="status-badge"></span>
                                </div>
                                <div class="progress-track">
                                    <div class="progress-fill"></div>
                                </div>
                            </div>
                            <div class="card-actions">
                                <button type="button" class="icon-action-btn queue-btn" title="Toevoegen aan Up next" aria-label="Toevoegen aan Up next">+</button>
                                <button type="button" class="icon-action-btn played-btn" title="Markeer als gespeeld" aria-label="Markeer als gespeeld">✓</button>
                                <button type="button" class="play-btn" aria-label="Afspelen">▶</button>
                            </div>
                        </div>
                    <?php endforeach; ?>
                </div>
            <?php endif; ?>
        </main>
    <?php endif; ?>

    <!-- Custom themed audiospeler (altijd zichtbaar en actief) -->
    <div id="player-bar" class="player-bar">
        <div class="player-seek-wrap">
            <input type="range" id="seek-slider" class="seek-slider" min="0" max="100" step="0.1" value="0" aria-label="Zoekpositie">
        </div>
        <div class="player-inner">
            <div class="now-playing">
                <img id="player-cover" src="<?= htmlspecialchars($initialCover, ENT_QUOTES, 'UTF-8') ?>" alt="Cover"<?= $initialCover !== '' ? '' : ' style="display:none;"' ?>>
                <div id="player-cover-placeholder" class="player-cover-placeholder"<?= $initialCover !== '' ? ' style="display:none;"' : '' ?> aria-hidden="true">♪</div>
                <div class="now-playing-text">
                    <div class="title" id="player-title">Kies een aflevering</div>
                    <div class="podcast" id="player-podcast"><?= htmlspecialchars($view === 'feed' ? $podcastTitle : $appName) ?></div>
                </div>
            </div>

            <div class="player-controls">
                <button type="button" id="skip-back-btn" class="ctrl-btn skip-btn" title="15 seconden terug" aria-label="15 seconden terug">
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <path d="M3 12a9 9 0 1 0 3-6.7L3 8"/>
                        <path d="M3 3v5h5"/>
                    </svg>
                    <span>15</span>
                </button>
                <button type="button" id="play-toggle-btn" class="play-toggle-btn" aria-label="Afspelen">
                    <svg id="icon-play" width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <path d="M7 4.5v15l13-7.5L7 4.5z"/>
                    </svg>
                    <svg id="icon-pause" width="20" height="20" viewBox="0 0 24 24" fill="currentColor" style="display:none;" aria-hidden="true">
                        <rect x="6" y="4" width="4.5" height="16" rx="1"/>
                        <rect x="13.5" y="4" width="4.5" height="16" rx="1"/>
                    </svg>
                </button>
                <button type="button" id="skip-forward-btn" class="ctrl-btn skip-btn" title="30 seconden vooruit" aria-label="30 seconden vooruit">
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <path d="M21 12a9 9 0 1 1-3-6.7L21 8"/>
                        <path d="M21 3v5h-5"/>
                    </svg>
                    <span>30</span>
                </button>
            </div>

            <div class="player-extra">
                <div class="time-display">
                    <span id="time-current">0:00</span> / <span id="time-duration">0:00</span>
                </div>
                <button type="button" id="speed-btn" class="speed-btn" title="Afspeelsnelheid" aria-label="Afspeelsnelheid">1x</button>
                <div class="volume-control">
                    <button type="button" id="mute-btn" class="ctrl-btn" title="Dempen" aria-label="Dempen">
                        <svg id="icon-vol-on" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="M11 5L6 9H2v6h4l5 4V5z"/>
                            <path d="M15.5 8.5a5 5 0 0 1 0 7"/>
                            <path d="M19 5a10 10 0 0 1 0 14"/>
                        </svg>
                        <svg id="icon-vol-off" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:none;" aria-hidden="true">
                            <path d="M11 5L6 9H2v6h4l5 4V5z"/>
                            <path d="M23 9l-6 6"/>
                            <path d="M17 9l6 6"/>
                        </svg>
                    </button>
                    <input type="range" id="volume-slider" class="volume-slider" min="0" max="1" step="0.02" value="1" aria-label="Volume">
                </div>
            </div>
        </div>
        <audio id="audio-player" preload="metadata"></audio>
    </div>

    <div id="toast" class="toast" role="status" aria-live="polite"></div>

    <script src="app.js"></script>
</body>
</html>
