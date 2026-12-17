"use strict";

var ASB = (function () {
    var POLL = 0.01;
    var SEARCH_TIMEOUT = 5;
    var SELECT_TIMEOUT = 2;
    var FAVORITE_TIMEOUT = 1.5;
    var NO_LOAD_AFTER = 300;
    var RESULT_GRACE = 250;
    var SETTLE = 150;
    var TEXT_SETTLE = 50;
    var WRONG_SAME = 500;
    var MAX_REFRESH = 3;
    var STALE_CHECK = 0.5;
    var STATUS_HOLD = 4;
    var BUSY_MAX = 12;
    var DISMISS_AFTER = 3;
    var TAB_GRACE = 1000;
    var TAB_RESCAN = [0.1, 1, 3];

    var OVERLAY_STYLE = "width: 100%; height: 100%; ignore-parent-flow: true; z-index: 9999; background-color: #000000b0;";
    var BOX_STYLE = "horizontal-align: center; vertical-align: center; flow-children: down; padding: 26px 56px; " +
        "background-image: url(\"s2r://panorama/images/textures/paper_tile_1k_02_dark_psd.vtex\"); " +
        "background-color: #10130Df0; border-bottom: 3px solid #69e799;";
    var SPINNER_STYLE = "width: 50px; height: 50px; horizontal-align: center; margin-bottom: 14px; " +
        "background-image: url(\"s2r://panorama/images/control_icons/spinner_png.vtex\"); background-size: contain; " +
        "animation-name: RotateIcon; animation-duration: 2s; animation-timing-function: linear; animation-iteration-count: infinite;";
    var TEXT_STYLE = "horizontal-align: center; font-family: oracle; font-size: 22px; font-weight: medium; color: #FFEFD7;";
    var HINT_STYLE = "horizontal-align: center; margin-top: 10px; font-size: 15px; color: #FFEFD7b0;";
    var OTHER_HERO_MSG = "현재 플레이 중인 영웅의 빌드만 미리보기·적용할 수 있습니다.";

    var data = (typeof ASB_BAKED !== "undefined") ? ASB_BAKED : null;
    var baked = data;
    var liveState = (typeof ASB_OFFLINE !== "undefined" && ASB_OFFLINE === true) ? "offline" : "loading";
    var pendingData = null;
    var selectedHero = null;
    var currentHero = null;
    var heroButtons = {};
    var busy = false;
    var activeRun = 0;
    var busyToken = 0;
    var statusToken = 0;
    var suppressHideUntil = 0;
    var rowById = {};
    var previewRow = null;
    var searchDirty = false;
    var runStarted = 0;
    var shownResult = { id: null, key: null };
    var hookedTabs = [];
    var otherTabOn = false;
    var ignoreTab = null;
    var detailsByName = {};

    function log(msg) { $.Msg("[ASB] " + msg); }
    function root() { return $.GetContextPanel(); }
    function find(id) { return root().FindChildTraverse(id); }
    function now() { return Date.now(); }

    function baseStatus() {
        if (!data) return liveState === "loading" ? "빌드 데이터를 불러오는 중…" : "빌드 데이터를 불러오지 못했습니다.";
        var text = "업데이트 " + data.post_updated;
        if (liveState === "offline") return text + " · 오프라인 버전";
        if (liveState === "loading") return text + " · 최신 데이터 확인 중…";
        if (liveState === "failed") return text + " · 내장 데이터 (최신 데이터를 불러오지 못함)";
        return text;
    }

    function setStatus(text) {
        var s = find("AsbStatus");
        if (!s) return;
        s.text = text;
        var token = ++statusToken;
        if (text === baseStatus()) return;
        $.Schedule(STATUS_HOLD, function () {
            if (token === statusToken && s.IsValid()) s.text = baseStatus();
        });
    }

    function ancestor(type) {
        var p = root();
        while (p && p.paneltype !== type) p = p.GetParent();
        return p;
    }

    function topRoot() {
        var p = root();
        while (p.GetParent()) p = p.GetParent();
        return p;
    }

    function activate(panel) {
        if (!panel || !panel.IsValid()) return false;
        try {
            $.DispatchEvent("Activated", panel, "mouse");
            return true;
        } catch (e) {
            log("activate failed: " + e);
            return false;
        }
    }

    function waitFor(check, timeout, onDone) {
        var deadline = now() + timeout * 1000;
        var run = activeRun;
        (function tick() {
            if (run !== activeRun) return;
            var ok = false;
            try { ok = check(); } catch (e) { log("check failed: " + e); }
            if (ok || now() > deadline) { onDone(ok); return; }
            $.Schedule(POLL, tick);
        })();
    }

    function overlayHost() { return ancestor("PopupBuildBrowser") || root(); }

    function showBusy(text) {
        var host = overlayHost();
        var ov = host.FindChild("AsbBusyOverlay");
        if (!ov) {
            ov = $.CreatePanel("Panel", host, "AsbBusyOverlay", { hittest: "true", style: OVERLAY_STYLE });
            var box = $.CreatePanel("Panel", ov, "AsbBusyBox", { style: BOX_STYLE });
            $.CreatePanel("Panel", box, "", { style: SPINNER_STYLE });
            $.CreatePanel("Label", box, "AsbBusyText", { style: TEXT_STYLE, text: "" });
        }
        ov.FindChildTraverse("AsbBusyText").text = text;
        var shownAt = now();
        var token = ++busyToken;
        ov.SetPanelEvent("onactivate", function () {
            if (now() - shownAt >= DISMISS_AFTER * 1000) cancelRun("작업을 취소했습니다.");
        });
        $.Schedule(DISMISS_AFTER, function () {
            if (token !== busyToken || !ov.IsValid()) return;
            $.CreatePanel("Label", ov.FindChildTraverse("AsbBusyBox"), "", { style: HINT_STYLE, text: "클릭하면 닫기" });
        });
        $.Schedule(BUSY_MAX, function () {
            if (token === busyToken && busy) { log("busy timeout"); cancelRun("시간이 초과되어 작업을 취소했습니다."); }
        });
    }

    function hideBusy() {
        busyToken++;
        var ov = overlayHost().FindChild("AsbBusyOverlay");
        if (ov) ov.DeleteAsync(0);
    }

    function endRun(msg, keepSearch) {
        if (!keepSearch) {
            clearSearch();
            searchDirty = false;
        }
        busy = false;
        hideBusy();
        if (pendingData) {
            var next = pendingData;
            pendingData = null;
            applyData(next);
        }
        if (msg) setStatus(msg);
    }

    function cancelRun(msg) {
        activeRun++;
        endRun(msg);
    }

    function detectCurrentHero() {
        var texts = [];
        try {
            topRoot().FindChildrenWithClassTraverse("HeroFavoritesHeaderLabel").forEach(function (l) {
                if (l.text) texts.push(l.text);
            });
        } catch (e) {
            log("hero detection failed: " + e);
        }
        var best = null, bestLen = 0;
        data.heroes.forEach(function (h) {
            [h.name_ko, h.name_post, h.name_en].forEach(function (n) {
                if (!n || n.length <= bestLen) return;
                if (texts.some(function (t) { return t.indexOf(n) >= 0; })) {
                    best = h.hero;
                    bestLen = n.length;
                }
            });
        });
        return best;
    }

    function label(parent, cls, text) {
        var l = $.CreatePanel("Label", parent, "");
        l.AddClass(cls);
        l.text = text;
    }

    function gameButton(parent, cls, text, onClick) {
        var b = $.CreatePanel("CitadelButton", parent, "", { "class": cls, text: text });
        b.SetPanelEvent("onactivate", onClick);
    }

    function renderHeroes() {
        var list = find("AsbHeroList");
        list.RemoveAndDeleteChildren();
        heroButtons = {};
        var ordered = data.heroes.filter(function (h) { return h.hero === currentHero; })
            .concat(data.heroes.filter(function (h) { return h.hero !== currentHero; }));
        ordered.forEach(function (h) {
            var isCurrent = h.hero === currentHero;
            var b = $.CreatePanel("Button", list, "");
            b.AddClass("AsbHeroButton");
            b.SetHasClass("Current", isCurrent);
            label(b, "AsbButtonLabel", (isCurrent ? "▶ " : "") + h.name_ko);
            b.SetPanelEvent("onactivate", function () { selectHero(h); });
            heroButtons[h.hero] = b;
        });
    }

    function selectHero(h) {
        selectedHero = h.hero;
        Object.keys(heroButtons).forEach(function (code) {
            heroButtons[code].SetHasClass("Selected", code === h.hero);
        });
        var list = find("AsbBuildList");
        list.RemoveAndDeleteChildren();
        rowById = {};
        previewRow = null;
        if (currentHero && h.hero !== currentHero) {
            label(list, "AsbWarn", OTHER_HERO_MSG);
        }
        h.builds.forEach(function (b) {
            var row = $.CreatePanel("Panel", list, "", { hittest: "true" });
            row.AddClass("AsbBuildRow");
            rowById[b.id] = row;
            var info = $.CreatePanel("Button", row, "");
            info.AddClass("AsbBuildInfo");
            info.SetPanelEvent("onactivate", function () { run(h, b.id, previewBuild); });
            var title = $.CreatePanel("Panel", info, "");
            title.AddClass("AsbBuildTitle");
            if (b.extra) label(title, "AsbExtraBadge", "번외");
            label(title, "AsbBuildName", b.name || "빌드 " + b.id);
            label(info, "AsbBuildMeta", "빌드ID " + b.id);
            gameButton(row, "AsbAction Small Fill", "사용", function () { run(h, b.id, useBuild); });
            gameButton(row, "AsbAction Small", "즐겨찾기", function () { run(h, b.id, favoriteBuild); });
        });
        if (h.note) label(list, "AsbNote", h.note);
    }

    function showCommunity() {
        hookTabs();
        if (otherTabOn !== false && barTabs().some(function (p) { return !isStockTab(p); })) {
            var stock = find(root().BHasClass("ShowMyBuilds") ? "AsbTabMyBuilds" : "AsbTabPublicBuilds");
            ignoreTab = { panel: stock, until: now() + TAB_GRACE };
            activate(stock);
            otherTabOn = false;
        }
        root().AddClass("AsbShowCommunity");
    }

    function hideCommunity() {
        if (now() < suppressHideUntil) return;
        root().RemoveClass("AsbShowCommunity");
        if (searchDirty && !busy) {
            searchDirty = false;
            clearSearch();
        }
    }

    function isStockTab(p) { return p.id === "AsbTabMyBuilds" || p.id === "AsbTabPublicBuilds"; }

    function barTabs() {
        var ours = find("AsbTabCommunity");
        return ours ? ours.GetParent().Children().filter(function (p) { return p !== ours; }) : [];
    }

    function onTab(tab, stock) {
        if (ignoreTab && ignoreTab.panel === tab) {
            var ignored = now() < ignoreTab.until;
            ignoreTab = null;
            if (ignored) return;
        }
        otherTabOn = !stock;
        hideCommunity();
    }

    function hookTabs() {
        try {
            barTabs().forEach(function (tab) {
                if (hookedTabs.indexOf(tab) >= 0) return;
                var stock = isStockTab(tab);
                hookedTabs.push(tab);
                if (!stock) otherTabOn = null;
                $.RegisterEventHandler("Activated", tab, function () { onTab(tab, stock); });
            });
        } catch (e) {
            log("tab hook failed: " + e);
        }
    }

    function visibleResults() {
        return find("HeroBuildList").Children().filter(function (p) {
            return p.BHasClass("HeroBuildListItem") && p.BHasClass("PublicBuild") && !p.BHasClass("HidePublic");
        });
    }

    function detailsId() {
        var labels = find("BuildDetails").FindChildrenWithClassTraverse("BuildID");
        return labels.length ? labels[0].text : "";
    }

    function showsId(text, id) {
        return new RegExp("(^|[^0-9])" + String(id) + "($|[^0-9])").test(text);
    }

    function detailsShows(id) { return showsId(detailsId(), id); }

    function clearSearch() {
        var entry = find("SearchTextEntry");
        if (!entry || entry.text === "") return;
        entry.text = "";
        activate(find("ClearSearchButton"));
    }

    function snapshot(id, item) {
        var entry = find("SearchTextEntry");
        return "id=" + id + " entry=" + (entry ? entry.text : "-") +
            " public=" + root().BHasClass("ShowPublicBuilds") + " loading=" + root().BHasClass("BuildsLoading") +
            " results=" + visibleResults().length + " details=" + (detailsId() || "-") +
            (item ? " item=" + (item.IsValid() ? ["Selected", "Favorite", "HidePublic", "ActiveBuild"].filter(function (c) {
                return item.BHasClass(c);
            }).join(",") : "invalid") : "");
    }

    function fail(where, id, item, msg) {
        log(where + " " + snapshot(id, item) + " t=" + (now() - runStarted) + "ms");
        return msg;
    }

    function resultKey(items) {
        return items.map(function (p) {
            return resultName(p) || "?";
        }).join("\n");
    }

    function resultName(item) {
        var names = item.FindChildrenWithClassTraverse("BuildName");
        return names.length ? names[0].text : "";
    }

    function search(id, onDone) {
        var before = resultKey(visibleResults());
        var staleKey = shownResult.id !== id && shownResult.key === before ? before : null;
        var started = now(), sawLoading = false, settledAt = 0, refreshes = 0, lastRefresh = 0;
        function refresh() {
            refreshes++;
            lastRefresh = now();
            sawLoading = false;
            settledAt = 0;
            activate(find("RefreshButton"));
        }
        waitFor(function () {
            if (!refreshes) {
                if (now() - started >= TEXT_SETTLE) refresh();
                return false;
            }
            if (root().BHasClass("BuildsLoading")) { sawLoading = true; settledAt = 0; return false; }
            var items = visibleResults();
            if (!sawLoading) {
                var since = now() - lastRefresh;
                if (since < RESULT_GRACE) return false;
                if (items.length === 0 || resultKey(items) === before) {
                    if (since < NO_LOAD_AFTER) return false;
                    if (refreshes < MAX_REFRESH) { refresh(); return false; }
                }
            }
            if (items.length === 1) return resultKey(items) !== staleKey;
            if (!settledAt) settledAt = now();
            if (now() - settledAt <= SETTLE) return false;
            if (items.length === 0 && refreshes < MAX_REFRESH) { refresh(); return false; }
            return true;
        }, SEARCH_TIMEOUT, function (ok) {
            var items = visibleResults();
            if (!ok) log("search timeout refreshes=" + refreshes + " stale=" + (staleKey !== null) + " " + snapshot(id));
            shownResult = items.length === 1 ? { id: id, key: resultKey(items) } : { id: null, key: null };
            onDone(items);
        });
    }

    function selectAndVerify(id, item, cb) {
        if (detailsShows(id) && item.BHasClass("Selected")) { cb(true); return; }
        var shownBefore = detailsId();
        function verify() {
            var matchedAt = 0, wrongAt = 0, wrong = false;
            waitFor(function () {
                var shown = item.IsValid() && item.BHasClass("Selected") ? detailsId() : "";
                if (!shown) { matchedAt = 0; wrongAt = 0; return false; }
                if (!showsId(shown, id)) {
                    matchedAt = 0;
                    if (!wrongAt) wrongAt = now();
                    if (now() - wrongAt < (shown === shownBefore ? WRONG_SAME : SETTLE)) return false;
                    wrong = true;
                } else {
                    wrongAt = 0;
                    if (!matchedAt) matchedAt = now();
                    if (now() - matchedAt < TEXT_SETTLE) return false;
                }
                detailsByName[resultName(item)] = shown;
                return true;
            }, SELECT_TIMEOUT, function (ok) { cb(ok && !wrong); });
        }
        if (!item.BHasClass("Selected")) {
            activate(item);
            verify();
            return;
        }
        activate(item);
        waitFor(function () { return !item.BHasClass("Selected"); }, SELECT_TIMEOUT, function (cleared) {
            if (cleared) activate(item);
            verify();
        });
    }

    function candidateRank(item, id) {
        var seen = detailsByName[resultName(item)];
        if (seen == null) return 1;
        return showsId(seen, id) ? 0 : 2;
    }

    function startSearch(id, onDone) {
        searchDirty = true;
        function go() {
            find("SearchTextEntry").text = String(id);
            search(id, onDone);
        }
        if (root().BHasClass("ShowPublicBuilds")) { go(); return; }
        suppressHideUntil = now() + TAB_GRACE;
        activate(find("AsbTabPublicBuilds"));
        waitFor(function () { return root().BHasClass("ShowPublicBuilds"); }, SELECT_TIMEOUT, function (ok) {
            if (!ok) log("public tab not shown");
            go();
        });
    }

    function run(hero, id, action) {
        if (busy) return;
        if (currentHero && hero.hero !== currentHero) {
            setStatus(OTHER_HERO_MSG);
            return;
        }
        if (!find("SearchTextEntry")) { setStatus("검색창을 찾지 못했습니다."); return; }

        busy = true;
        activeRun++;
        runStarted = now();
        if (action === useBuild) showBusy("빌드 " + id + " 적용 중…");
        else setStatus("빌드 " + id + (action === previewBuild ? " 불러오는 중…" : " 즐겨찾기 추가 중…"));
        if (action === previewBuild) markPreview(null);
        var retried = false;

        startSearch(id, pick);

        function retry() {
            if (retried) return false;
            retried = true;
            startSearch(id, pick);
            return true;
        }

        function pick(items) {
            if (items.length === 0) {
                endRun(fail("search", id, null, "빌드 " + id + "을(를) 찾지 못했습니다. (삭제되었거나 다른 영웅의 빌드)"));
                return;
            }
            if (items.length === 1 && action === favoriteBuild) {
                action(id, items[0]);
                return;
            }
            items = items.map(function (item, i) { return { item: item, rank: candidateRank(item, id), i: i }; })
                .sort(function (a, b) { return a.rank - b.rank || a.i - b.i; })
                .map(function (c) { return c.item; });
            var candidate = 0;
            function tryCandidate() {
                var item = items[candidate++];
                selectAndVerify(id, item, function (ok) {
                    if (!ok && candidate < items.length) { tryCandidate(); return; }
                    if (!ok && retry()) return;
                    if (!ok) {
                        endRun(fail("search", id, item, "빌드 " + id + " 검색 결과의 빌드ID를 확인하지 못했습니다."));
                        return;
                    }
                    action(id, item);
                });
            }
            tryCandidate();
        }
    }

    function markPreview(row) {
        if (previewRow && previewRow.IsValid()) previewRow.RemoveClass("Selected");
        previewRow = row || null;
        if (previewRow) previewRow.AddClass("Selected");
    }

    function previewBuild(id) {
        markPreview(rowById[id]);
        endRun("빌드 " + id + " 미리보기", root().BHasClass("AsbShowCommunity"));
    }

    function useBuild(id, item) {
        if (!item.BHasClass("ActiveBuild")) {
            var btn = item.FindChildrenWithClassTraverse("Small").filter(function (p) {
                return p.paneltype === "CitadelButton";
            })[0];
            if (!activate(btn)) { endRun(fail("use button", id, item, "빌드 사용 버튼을 찾지 못했습니다.")); return; }
        }
        endRun(null);
        var popup = ancestor("PopupBuildBrowser");
        if (popup) activate(popup.FindChildTraverse("LeftCommandPanel"));
    }

    function favoriteBuild(id, item) {
        var keep = detailsShows(id) && root().BHasClass("AsbShowCommunity");
        if (!item.BHasClass("Favorite")) { clickFavorite(id, item, keep); return; }
        waitFor(function () { return !item.IsValid() || !item.BHasClass("Favorite"); }, STALE_CHECK, function (cleared) {
            if (cleared && item.IsValid()) clickFavorite(id, item, keep);
            else endRun("빌드 " + id + "은(는) 이미 즐겨찾기에 있습니다.", keep);
        });
    }

    function clickFavorite(id, item, keep) {
        if (!activate(item.FindChildTraverse("FavoriteIcon"))) {
            endRun(fail("favorite icon", id, item, "즐겨찾기 버튼을 찾지 못했습니다."), keep);
            return;
        }
        waitFor(function () { return item.BHasClass("Favorite"); }, FAVORITE_TIMEOUT, function (ok) {
            endRun(ok ? "빌드 " + id + " 즐겨찾기에 추가했습니다. (내 빌드 탭)" : fail("favorite", id, item, "빌드 " + id + " 즐겨찾기 실패"), keep);
        });
    }

    function applyData(next) {
        var previewed = null;
        Object.keys(rowById).forEach(function (id) { if (rowById[id] === previewRow) previewed = id; });
        data = next;
        currentHero = detectCurrentHero();
        renderHeroes();
        var pick = null;
        data.heroes.forEach(function (h) { if (h.hero === selectedHero) pick = h; });
        if (!pick) data.heroes.forEach(function (h) { if (h.hero === currentHero) pick = h; });
        if (pick) selectHero(pick);
        if (previewed && rowById[previewed]) markPreview(rowById[previewed]);
        setStatus(baseStatus());
    }

    function onLive(result) {
        if (!result.ok) {
            liveState = "failed";
            if (!busy) setStatus(baseStatus());
            return;
        }
        liveState = "live";
        var next = ASB_LIVE.Choose(baked, result.data);
        if (next === data) { if (!busy) setStatus(baseStatus()); return; }
        if (busy) { pendingData = next; return; }
        applyData(next);
    }

    function init() {
        hideBusy();
        hookTabs();
        TAB_RESCAN.forEach(function (t) { $.Schedule(t, hookTabs); });
        if (data) {
            currentHero = detectCurrentHero();
            renderHeroes();
            data.heroes.forEach(function (h) { if (h.hero === currentHero) selectHero(h); });
        }
        if (liveState === "loading" && typeof ASB_LIVE === "undefined") liveState = "failed";
        setStatus(baseStatus());
        if (liveState === "loading") ASB_LIVE.Load(root(), onLive);
    }

    return { Init: init, ShowCommunity: showCommunity };
})();
