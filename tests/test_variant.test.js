"use strict";

const { test, mock, before, after, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { createEnv, addTabBar, fixtureData, okFetch } = require("./harness/panorama.js");

const ROOT = path.resolve(__dirname, "..");
let dir;

before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "asb-test-variant-"));
    const python = process.platform === "win32" ? "python" : "python3";
    const res = spawnSync(python, ["-I", path.join(ROOT, "tools", "test_variant.py"), "--emit", dir, "--release", "."], { encoding: "utf8" });
    assert.equal(res.status, 0, res.stderr || res.stdout);
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

beforeEach(() => mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_800_000_000_000 }));
afterEach(() => mock.timers.reset());

const emitted = (rel) => path.join(dir, ...rel.split("/"));

function setup() {
    const env = createEnv({ fetch: okFetch(JSON.stringify(fixtureData())) });
    for (const p of ["Asb", "AsbT"]) {
        ["Status", "HeroList", "BuildList"].forEach((id) => env.$.CreatePanel(id === "Status" ? "Label" : "Panel", env.context, p + id));
    }
    ["SearchTextEntry", "HeroBuildList", "BuildDetails", "RefreshButton", "ClearSearchButton"].forEach((id) => env.$.CreatePanel("Panel", env.context, id));
    const g = env.loadScript([
        "mod/src/panorama/scripts/asb/asb_live.js",
        "mod/src/panorama/scripts/asb/asb_main.js",
        emitted("panorama/scripts/asbt/asbt_live.js"),
        emitted("panorama/scripts/asbt/asbt_main.js"),
    ], { ASB_BAKED: fixtureData(), ASBT_BAKED: fixtureData() });
    const tabs = addTabBar(env, g.ASB);
    tabs.test = env.$.CreatePanel("Panel", tabs.bar, "AsbTTabCommunity", { "class": "AsbTTab HeroSelectorTab" });
    tabs.test.SetPanelEvent("onactivate", () => g.ASBT.ShowCommunity());
    env.setTabFilter(1);
    g.ASBT_BOOT();
    env.filterCalls.length = 0;
    const shown = () => {
        const release = env.context.BHasClass("AsbShowCommunity");
        const testTab = env.context.BHasClass("AsbTShowCommunity");
        if (release && testTab) return "both";
        if (release) return "release";
        if (testTab) return "test";
        return env.context.BHasClass("ShowMyBuilds") ? "my" : "public";
    };
    const heroCount = (p) => env.context.FindChildTraverse(p + "HeroList").Children().length;
    return { env, tabs, shown, heroCount };
}

test("merged layout has the release tab, then the test tab, and boots both", () => {
    const xml = fs.readFileSync(emitted("panorama/layout/citadel_ui_build_selector.xml"), "utf8");
    const order = ["styles/asb/asb_panel.css", "styles/asbt/asbt_panel.css", "scripts/asb/asb_main.js", "scripts/asbt/asbt_main.js",
        'id="AsbTabCommunity"', 'text="메타 빌드"', 'id="AsbTTabCommunity"', 'text="메타 빌드 (테스트)"', 'id="AsbCommunity"', 'id="AsbTCommunity"'];
    const at = order.map((s) => xml.indexOf(s));
    at.forEach((i, n) => assert.ok(i >= 0, "missing " + order[n]));
    assert.deepEqual([...at].sort((a, b) => a - b), at, "in order");
    assert.match(xml, /onload="ASBT_BOOT\(\)"/);
    assert.equal((xml.match(/id="AsbTabMyBuilds"/g) || []).length, 1, "stock tabs kept once, not renamed");
});

test("the test copy keeps the relay protocol and has its own cache", () => {
    const live = fs.readFileSync(emitted("panorama/scripts/asbt/asbt_live.js"), "utf8");
    assert.match(live, /"ASB1\|"/);
    assert.match(live, /"asbt_live_cache"/);
    const css = fs.readFileSync(emitted("panorama/styles/asbt/asbt_panel.css"), "utf8");
    assert.doesNotMatch(css, /\bAsb(?!T)/);
});

test("both tabs load their lists", async () => {
    const s = setup();
    await s.env.advance(5000);
    assert.ok(s.heroCount("Asb") > 0, "release list");
    assert.ok(s.heroCount("AsbT") > 0, "test list");
});

test("switching between the release and test tabs keeps exactly one on", async () => {
    const s = setup();
    await s.env.advance(3500);
    for (let i = 0; i < 3; i++) {
        s.tabs.test.click();
        assert.equal(s.shown(), "test", "round " + i);
        await s.env.advance(1500);
        assert.equal(s.shown(), "test", "round " + i + " settled");
        s.tabs.ours.click();
        assert.equal(s.shown(), "release", "round " + i);
        await s.env.advance(1500);
        assert.equal(s.shown(), "release", "round " + i + " settled");
    }
    s.tabs.my.click();
    assert.equal(s.shown(), "my");
    s.tabs.test.click();
    await s.env.advance(1500);
    s.tabs.pub.click();
    assert.equal(s.shown(), "public");
});
