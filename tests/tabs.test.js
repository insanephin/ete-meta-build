"use strict";

const { test, mock, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const { createEnv, addTabBar, addTabMod, fixtureData, okFetch } = require("./harness/panorama.js");

const SCRIPTS = ["mod/src/panorama/scripts/asb/asb_live.js", "mod/src/panorama/scripts/asb/asb_main.js"];

beforeEach(() => mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_800_000_000_000 }));
afterEach(() => mock.timers.reset());

function setup({ otherMod = "none", startOn = false } = {}) {
    const env = createEnv({ fetch: okFetch(JSON.stringify(fixtureData())) });
    ["AsbStatus", "AsbHeroList", "AsbBuildList", "SearchTextEntry", "HeroBuildList", "BuildDetails", "RefreshButton", "ClearSearchButton"]
        .forEach((id) => env.$.CreatePanel(id === "AsbStatus" ? "Label" : "Panel", env.context, id));
    const ASB = env.loadScript(SCRIPTS, { ASB_BAKED: fixtureData() }).ASB;
    const tabs = addTabBar(env, ASB);
    env.setTabFilter(1);
    let mod = null;
    if (otherMod === "before") mod = addTabMod(env, tabs, { startOn });
    ASB.Init();
    if (otherMod === "after") mod = addTabMod(env, tabs, { startOn });
    env.filterCalls.length = 0;
    const shown = () => {
        const ours = env.context.BHasClass("AsbShowCommunity");
        const theirs = !!(mod && mod.on);
        if (ours && theirs) return "both";
        if (ours) return "meta";
        if (theirs) return "other";
        return env.context.BHasClass("ShowMyBuilds") ? "my" : "public";
    };
    return { env, tabs, mod: () => mod, shown };
}

for (const order of ["before", "after"]) {
    test(`meta tab -> other mod's tab hides the meta list (other mod loads ${order})`, async () => {
        const s = setup({ otherMod: order });
        s.tabs.ours.click();
        assert.equal(s.shown(), "meta");
        await s.env.advance(1500);
        s.mod().tab.click();
        assert.equal(s.shown(), "other");
    });

    test(`other mod's tab -> meta tab turns the other mod off (other mod loads ${order})`, async () => {
        const s = setup({ otherMod: order });
        s.mod().tab.click();
        assert.equal(s.shown(), "other");
        s.tabs.ours.click();
        assert.equal(s.shown(), "meta");
        await s.env.advance(1500);
        assert.equal(s.shown(), "meta", "still on the meta tab once things settle");
    });

    test(`switching back and forth keeps exactly one tab on (other mod loads ${order})`, async () => {
        const s = setup({ otherMod: order });
        for (let i = 0; i < 3; i++) {
            s.mod().tab.click();
            assert.equal(s.shown(), "other", "round " + i);
            await s.env.advance(1500);
            s.tabs.ours.click();
            assert.equal(s.shown(), "meta", "round " + i);
            await s.env.advance(1500);
        }
        s.tabs.my.click();
        assert.equal(s.shown(), "my");
    });

    test(`other mod opened on its own tab, then meta tab (other mod loads ${order})`, async () => {
        const s = setup({ otherMod: order, startOn: true });
        assert.equal(s.shown(), "other");
        s.tabs.ours.click();
        assert.equal(s.shown(), "meta");
    });
}

test("a stock tab clicked right after the meta tab still leaves it", async () => {
    const s = setup({ otherMod: "after", startOn: true });
    s.tabs.ours.click();
    assert.equal(s.shown(), "meta");
    await s.env.advance(100);
    s.tabs.pub.click();
    assert.equal(s.shown(), "public");
});

test("stock tabs still leave the meta tab", async () => {
    const s = setup({ otherMod: "after" });
    s.tabs.ours.click();
    await s.env.advance(1500);
    s.tabs.pub.click();
    assert.equal(s.shown(), "public");
    s.tabs.ours.click();
    await s.env.advance(1500);
    s.tabs.my.click();
    assert.equal(s.shown(), "my");
});

test("without other mods the meta tab does not touch the stock tab filter", async () => {
    const s = setup();
    s.tabs.ours.click();
    await s.env.advance(1500);
    assert.equal(s.shown(), "meta");
    assert.deepEqual(s.env.filterCalls, []);
    s.tabs.my.click();
    assert.equal(s.shown(), "my");
});

test("going meta -> stock -> meta with another mod installed does not touch the filter", async () => {
    const s = setup({ otherMod: "after" });
    await s.env.advance(3500);
    s.tabs.my.click();
    s.env.filterCalls.length = 0;
    s.tabs.ours.click();
    await s.env.advance(1500);
    assert.equal(s.shown(), "meta");
    assert.deepEqual(s.env.filterCalls, [], "no stock tab clicked when the other mod is already off");
});
