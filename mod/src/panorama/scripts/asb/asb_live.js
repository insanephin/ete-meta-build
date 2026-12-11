"use strict";

var ASB_LIVE = (function () {
    var RELAY_URL = "https://insanephin.github.io/ete-meta-build/relay.html";
    var CHUNK = 3800;
    var DELAY_MS = 20;
    var START_WAIT = 1.0;
    var START_RETRY = 2.0;
    var START_ATTEMPTS = 3;
    var SILENCE_RESEND = 3.0;
    var RESENDS = 2;
    var TOTAL_TIMEOUT = 20;
    var CACHE_TTL = 600;
    var CACHE_KEY = "asb_live_cache";
    var WATCH = 0.5;
    var DATE = /^\d{4}-\d{2}-\d{2}$/;

    function log(msg) { $.Msg("[ASB-LIVE] " + msg); }
    function nowSec() { return Date.now() / 1000; }
    function topOf(p) { while (p.GetParent()) p = p.GetParent(); return p; }

    function validate(d) {
        if (!d || typeof d !== "object") return "not an object";
        if (d.schema !== 2) return "schema is not 2";
        if (!Array.isArray(d.heroes) || !d.heroes.length) return "no heroes";
        if (typeof d.post_updated !== "string" || !DATE.test(d.post_updated)) return "bad post_updated";
        for (var i = 0; i < d.heroes.length; i++) {
            var h = d.heroes[i];
            if (!h || !h.hero || typeof h.name_ko !== "string" || !h.name_ko || !Array.isArray(h.builds)) return "bad hero " + (h && h.hero);
            if (h.note != null && typeof h.note !== "string") return "bad note in " + h.hero;
            for (var j = 0; j < h.builds.length; j++) {
                var b = h.builds[j];
                if (!b || typeof b.id !== "number" || b.id % 1 !== 0 || typeof b.name !== "string") return "bad build in " + h.hero;
            }
        }
        return null;
    }

    function choose(baked, live) {
        if (!live || validate(live) !== null) return baked;
        if (baked && String(live.post_updated) < String(baked.post_updated)) return baked;
        return live;
    }

    function readCache(top) {
        try {
            var kept = JSON.parse(top.GetAttributeString(CACHE_KEY, "") || "null");
            if (kept && nowSec() - kept.at < CACHE_TTL) {
                var data = JSON.parse(kept.json);
                if (validate(data) === null) return { at: kept.at, data: data };
            }
        } catch (e) {}
        return null;
    }

    function load(host, onResult) {
        var top = topOf(host);
        var kept = readCache(top);
        if (kept) {
            log("using data fetched " + Math.round(nowSec() - kept.at) + "s ago");
            $.Schedule(0, function () { if (host.IsValid()) onResult({ ok: true, data: kept.data, cached: true }); });
            return;
        }

        var started = Date.now(), finished = false, holder = null, view = null;
        var attempts = 0, sawStart = false;
        var parts = null, have = 0, total = 0, expected = -1, lastChunkAt = 0, resends = 0;

        function gone() {
            if (finished) return true;
            if (host.IsValid()) return false;
            finished = true;
            return true;
        }

        function end(result) {
            if (finished) return;
            finished = true;
            try { if (holder && holder.IsValid()) holder.DeleteAsync(0); } catch (e) {}
            if (!host.IsValid()) return;
            if (!result.ok) log("failed: " + result.reason);
            onResult(result);
        }

        function query(q) {
            q.v = 1;
            q.now = Date.now();
            return RELAY_URL + "#q=" + encodeURIComponent(JSON.stringify(q));
        }

        function request() {
            attempts++;
            sawStart = false;
            view.SetURL(query({ id: 1, cmd: "builds", chunk: CHUNK, delay: DELAY_MS }));
            $.Schedule(START_RETRY, function () {
                if (gone() || sawStart || attempts >= START_ATTEMPTS) return;
                log("no response from the web view, asking again");
                request();
            });
        }

        function complete() {
            var json = parts.join("");
            if (expected >= 0 && json.length !== expected) { end({ ok: false, reason: "got " + json.length + " of " + expected + " chars" }); return; }
            var data;
            try { data = JSON.parse(json); } catch (e) { end({ ok: false, reason: "unreadable answer (" + e + ")" }); return; }
            var bad = validate(data);
            if (bad) { end({ ok: false, reason: bad }); return; }
            try { top.SetAttributeString(CACHE_KEY, JSON.stringify({ at: nowSec(), json: json })); } catch (e) {}
            log("loaded " + total + " chunks, " + json.length + " chars in " + (Date.now() - started) + "ms, post_updated " + data.post_updated);
            end({ ok: true, data: data, cached: false });
        }

        function onTitle(title) {
            if (gone()) return;
            title = String(title);
            if (title.indexOf("ASB1|") !== 0) return;
            var f = title.slice(5).split("|");
            if (f.length < 3) return;
            var id = Number(f[0]), kind = f[1], text = f.slice(2).join("|");
            if (kind === "e") { end({ ok: false, reason: "relay: " + text }); return; }
            if (id !== 1 || kind === "s") return;
            if (kind === "h") { expected = Number(text.split("_")[0]); return; }
            var slash = kind.indexOf("/");
            if (slash < 0) return;
            var i = Number(kind.slice(0, slash)), n = Number(kind.slice(slash + 1));
            if (!(n > 0) || !(i >= 0 && i < n) || i % 1 !== 0 || n % 1 !== 0) return;
            if (!parts || total !== n) { parts = new Array(n); have = 0; total = n; }
            lastChunkAt = Date.now();
            if (parts[i] === undefined) { parts[i] = text; have++; }
            if (have === total) complete();
        }

        function watch() {
            if (gone()) return;
            var t = Date.now();
            if (t - started >= TOTAL_TIMEOUT * 1000) {
                end({ ok: false, reason: "timeout after " + TOTAL_TIMEOUT + "s" + (parts ? " (" + have + "/" + total + " chunks)" : "") });
                return;
            }
            if (parts && have < total && resends < RESENDS && t - lastChunkAt >= SILENCE_RESEND * 1000) {
                resends++;
                lastChunkAt = t;
                var missing = [];
                for (var i = 0; i < total; i++) if (parts[i] === undefined) missing.push(i);
                log("asking again for chunks " + missing.join(","));
                view.SetURL(query({ id: 100 + resends, cmd: "resend", of: 1, parts: missing }));
            }
            $.Schedule(WATCH, watch);
        }

        try {
            holder = $.CreatePanel("Panel", host, "");
            holder.AddClass("AsbRelay");
            view = $.CreatePanel("CitadelHTMLPanel", holder, "");
            view.style.width = "100%";
            view.style.height = "100%";
            $.RegisterEventHandler("HTMLTitle", view, function (panel, title) {
                try { onTitle(title); } catch (e) { end({ ok: false, reason: "title handler (" + e + ")" }); }
            });
            $.RegisterEventHandler("HTMLStartRequest", view, function () { sawStart = true; });
            $.RegisterEventHandler("HTMLURLChanged", view, function (panel, url) {
                if (String(url).indexOf("http://error/") === 0) end({ ok: false, reason: "relay page unreachable" });
            });
        } catch (e) {
            $.Schedule(0, function () { end({ ok: false, reason: "web view unavailable (" + e + ")" }); });
            return;
        }
        log("loading " + RELAY_URL);
        $.Schedule(START_WAIT, function () { if (!gone()) request(); });
        $.Schedule(WATCH, watch);
    }

    return { Load: load, Validate: validate, Choose: choose };
})();
