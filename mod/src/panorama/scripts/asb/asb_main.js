"use strict";

var ASB = (function () {
    var POLL = 0.01;
    var SEARCH_TIMEOUT = 5;
    var SELECT_TIMEOUT = 2;
    var FAVORITE_TIMEOUT = 1.5;
    var NO_LOAD_AFTER = 300;
    var RESULT_GRACE = 250;
    var SETTLE = 150;
    var STATUS_HOLD = 4;
    var BUSY_MAX = 12;
    var DISMISS_AFTER = 3;

    var OVERLAY_STYLE = "width: 100%; height: 100%; ignore-parent-flow: true; z-index: 9999; background-color: #000000b0;";
    var BOX_STYLE = "horizontal-align: center; vertical-align: center; flow-children: down; padding: 26px 56px; " +
        "background-image: url(\"s2r://panorama/images/textures/paper_tile_1k_02_dark_psd.vtex\"); " +
        "background-color: #10130Df0; border-bottom: 3px solid #69e799;";
    var SPINNER_STYLE = "width: 50px; height: 50px; horizontal-align: center; margin-bottom: 14px; " +
        "background-image: url(\"s2r://panorama/images/control_icons/spinner_png.vtex\"); background-size: contain; " +
        "animation-name: RotateIcon; animation-duration: 2s; animation-timing-function: linear; animation-iteration-count: infinite;";
    var TEXT_STYLE = "horizontal-align: center; font-family: oracle; font-size: 22px; font-weight: medium; color: #FFEFD7;";
    var HINT_STYLE = "horizontal-align: center; margin-top: 10px; font-size: 15px; color: #FFEFD7b0;";

    var data = (typeof ASB_BAKED !== "undefined") ? ASB_BAKED : null;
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

    function log(msg) { $.Msg("[ASB] " + msg); }
    function root() { return $.GetContextPanel(); }
    function find(id) { return root().FindChildTraverse(id); }
    function now() { return Date.now(); }

    function baseStatus() {
        return data ? "업데이트 " + data.post_updated : "빌드 데이터 없음";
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
            if (token === busyToken && busy) cancelRun("시간이 초과되어 작업을 취소했습니다.");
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
        Object.keys(heroButtons).forEach(function (code) {
            heroButtons[code].SetHasClass("Selected", code === h.hero);
        });
        var list = find("AsbBuildList");
        list.RemoveAndDeleteChildren();
        rowById = {};
        previewRow = null;
        if (currentHero && h.hero !== currentHero) {
            label(list, "AsbWarn", "현재 플레이 중인 영웅의 빌드만 미리보기·적용할 수 있습니다.");
        }
        h.builds.forEach(function (b) {
            var row = $.CreatePanel("Panel", list, "", { hittest: "true" });
            row.AddClass("AsbBuildRow");
            rowById[b.id] = row;
            var info = $.CreatePanel("Button", row, "");
            info.AddClass("AsbBuildInfo");
            info.SetPanelEvent("onactivate", function () { run(h, b.id, previewBuild); });
            label(info, "AsbBuildName", b.name || "빌드 " + b.id);
            label(info, "AsbBuildMeta", "빌드ID " + b.id + (b.extra ? "  ·  번외" : ""));
            gameButton(row, "AsbAction Small Fill", "사용", function () { run(h, b.id, useBuild); });
            gameButton(row, "AsbAction Small", "즐겨찾기", function () { run(h, b.id, favoriteBuild); });
        });
        if (h.note) label(list, "AsbNote", h.note);
    }

    function showCommunity() {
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

    function hookGameTabs() {
        ["AsbTabMyBuilds", "AsbTabPublicBuilds"].forEach(function (id) {
            try {
                $.RegisterEventHandler("Activated", find(id), hideCommunity);
            } catch (e) {
                log("tab hook failed: " + e);
            }
        });
    }

    function visibleResults() {
        return find("HeroBuildList").Children().filter(function (p) {
            return p.BHasClass("HeroBuildListItem") && p.BHasClass("PublicBuild") && !p.BHasClass("HidePublic");
        });
    }

    function detailsShows(id) {
        var labels = find("BuildDetails").FindChildrenWithClassTraverse("BuildID");
        return labels.length > 0 && labels[0].text.indexOf(String(id)) >= 0;
    }

    function clearSearch() {
        var entry = find("SearchTextEntry");
        if (!entry || entry.text === "") return;
        entry.text = "";
        activate(find("ClearSearchButton"));
    }

    function resultKey(items) {
        return items.map(function (p) {
            var names = p.FindChildrenWithClassTraverse("BuildName");
            return names.length ? names[0].text : "?";
        }).join("\n");
    }

    function search(viaTab, onDone) {
        var before = resultKey(visibleResults());
        var started = now(), sawLoading = false, nudged = false, settledAt = 0;
        if (viaTab) {
            suppressHideUntil = now() + 1000;
            activate(find("AsbTabPublicBuilds"));
        } else {
            activate(find("RefreshButton"));
        }
        waitFor(function () {
            if (root().BHasClass("BuildsLoading")) { sawLoading = true; settledAt = 0; return false; }
            var items = visibleResults();
            var elapsed = now() - started;
            if (!sawLoading && resultKey(items) === before) {
                if (!nudged && elapsed > NO_LOAD_AFTER) {
                    nudged = true;
                    activate(find("RefreshButton"));
                }
                return false;
            }
            if (!sawLoading && elapsed < RESULT_GRACE) return false;
            if (items.length === 1) return true;
            if (items.length === 0 && !sawLoading) return false;
            if (!settledAt) settledAt = now();
            return now() - settledAt > SETTLE;
        }, SEARCH_TIMEOUT, function () {
            onDone(visibleResults());
        });
    }

    function selectAndVerify(id, item, cb) {
        if (detailsShows(id) && item.BHasClass("Selected")) { cb(true); return; }
        function verify() {
            waitFor(function () { return detailsShows(id); }, SELECT_TIMEOUT, cb);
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

    function alreadyShown(id) {
        var entry = find("SearchTextEntry");
        return entry && entry.text === String(id) && root().BHasClass("ShowPublicBuilds") &&
            !root().BHasClass("BuildsLoading") && visibleResults().length === 1 && detailsShows(id);
    }

    function startSearch(id, onDone) {
        searchDirty = true;
        find("SearchTextEntry").text = String(id);
        search(!root().BHasClass("ShowPublicBuilds"), onDone);
    }

    function run(hero, id, action) {
        if (busy) return;
        if (currentHero && hero.hero !== currentHero) {
            setStatus("현재 플레이 중인 영웅의 빌드만 미리보기·적용할 수 있습니다.");
            return;
        }
        if (!find("SearchTextEntry")) { setStatus("검색창을 찾지 못했습니다."); return; }

        busy = true;
        activeRun++;
        if (action === previewBuild) {
            markPreview(null);
            setStatus("빌드 " + id + " 불러오는 중…");
        } else showBusy(action === useBuild ? "빌드 " + id + " 적용 중…" : "빌드 " + id + " 즐겨찾기 추가 중…");
        var retried = false;

        if (alreadyShown(id)) {
            action(id, visibleResults()[0], function (cb) { cb(true); });
            return;
        }
        startSearch(id, pick);

        function retry() {
            if (retried) return false;
            retried = true;
            startSearch(id, pick);
            return true;
        }

        function pick(items) {
            if (items.length !== 1) {
                if (items.length > 1 && retry()) return;
                endRun(items.length === 0
                    ? "빌드 " + id + "을(를) 찾지 못했습니다. (삭제되었거나 다른 영웅의 빌드)"
                    : "빌드 " + id + " 검색 결과가 " + items.length + "개라 중단했습니다.");
                return;
            }
            var item = items[0];
            action(id, item, function (cb) {
                selectAndVerify(id, item, function (ok) {
                    if (!ok && action !== favoriteBuild && retry()) return;
                    cb(ok);
                });
            });
        }
    }

    function markPreview(row) {
        if (previewRow && previewRow.IsValid()) previewRow.RemoveClass("Selected");
        previewRow = row || null;
        if (previewRow) previewRow.AddClass("Selected");
    }

    function previewBuild(id, item, verify) {
        verify(function (ok) {
            markPreview(ok ? rowById[id] : null);
            endRun(ok ? "빌드 " + id + " 미리보기" : "빌드 " + id + " 확인 실패", ok && root().BHasClass("AsbShowCommunity"));
        });
    }

    function useBuild(id, item, verify) {
        verify(function (ok) {
            if (!ok) { endRun("빌드 " + id + " 확인 실패 — 적용하지 않았습니다."); return; }
            if (!item.BHasClass("ActiveBuild")) {
                var btn = item.FindChildrenWithClassTraverse("Small").filter(function (p) {
                    return p.paneltype === "CitadelButton";
                })[0];
                if (!activate(btn)) { endRun("빌드 사용 버튼을 찾지 못했습니다."); return; }
            }
            endRun(null);
            var popup = ancestor("PopupBuildBrowser");
            if (popup) activate(popup.FindChildTraverse("LeftCommandPanel"));
        });
    }

    function favoriteBuild(id, item, verify) {
        if (item.BHasClass("Favorite")) {
            verify(function (ok) {
                endRun(ok ? "빌드 " + id + "은(는) 이미 즐겨찾기에 있습니다." : "빌드 " + id + " 확인 실패");
            });
            return;
        }
        var star = item.FindChildTraverse("FavoriteIcon");
        activate(star);
        waitFor(function () { return item.BHasClass("Favorite"); }, FAVORITE_TIMEOUT, function (fav) {
            if (!fav) { endRun("빌드 " + id + " 즐겨찾기 실패"); return; }
            verify(function (ok) {
                if (!ok) {
                    activate(star);
                    endRun("빌드 " + id + " 확인 실패 — 즐겨찾기를 취소했습니다.");
                    return;
                }
                endRun("빌드 " + id + " 즐겨찾기에 추가했습니다. (내 빌드 탭)");
            });
        });
    }

    function init() {
        hideBusy();
        hookGameTabs();
        if (!data) { setStatus(baseStatus()); return; }
        currentHero = detectCurrentHero();
        renderHeroes();
        data.heroes.forEach(function (h) { if (h.hero === currentHero) selectHero(h); });
        setStatus(baseStatus());
    }

    return { Init: init, ShowCommunity: showCommunity };
})();
