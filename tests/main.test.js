"use strict";

const { test, mock, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const { createEnv, fixtureData, okFetch } = require("./harness/panorama.js");

const SCRIPTS = ["mod/src/panorama/scripts/asb/asb_live.js", "mod/src/panorama/scripts/asb/asb_main.js"];

beforeEach(() => mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_800_000_000_000 }));
afterEach(() => mock.timers.reset());

function liveData() {
    const d = fixtureData();
    d.post_updated = "2026-12-20";
    d.heroes.push({ hero: "hero_newcomer", name_ko: "새영웅", name_post: "새영웅", name_en: "Newcomer", builds: [{ id: 1234567, name: "새 빌드", extra: false }], note: null });
    return d;
}

function bakedData(date) {
    const d = fixtureData();
    d.post_updated = date;
    return d;
}

function setup({ baked, fetch }) {
    const env = createEnv({ fetch: fetch || okFetch(JSON.stringify(liveData())) });
    const $ = env.$;
    ["AsbStatus", "AsbHeroList", "AsbBuildList", "SearchTextEntry", "HeroBuildList", "BuildDetails", "RefreshButton", "ClearSearchButton", "AsbTabMyBuilds", "AsbTabPublicBuilds"]
        .forEach((id) => $.CreatePanel(id === "AsbStatus" ? "Label" : "Panel", env.context, id));
    const globals = baked === undefined ? {} : { ASB_BAKED: baked };
    const ASB = env.loadScript(SCRIPTS, globals).ASB;
    const status = () => env.context.FindChildTraverse("AsbStatus").text;
    const heroNames = () => env.context.FindChildTraverse("AsbHeroList").Children().map((b) => b.Children()[0].text);
    const heroButton = (name) => env.context.FindChildTraverse("AsbHeroList").Children().find((b) => b.Children()[0].text.endsWith(name));
    return { env, ASB, status, heroNames, heroButton };
}

test("shows baked data, then switches to newer live data", async () => {
    const s = setup({ baked: bakedData("2026-12-07") });
    s.ASB.Init();
    assert.equal(s.status(), "업데이트 2026-12-07 · 최신 데이터 확인 중…");
    assert.ok(!s.heroNames().includes("새영웅"));
    await s.env.advance(5000);
    assert.equal(s.status(), "업데이트 2026-12-20");
    assert.ok(s.heroNames().includes("새영웅"), s.heroNames().join(","));
});

test("keeps baked data when the live load fails", async () => {
    const s = setup({ baked: bakedData("2026-12-07"), fetch: async () => ({ ok: false, status: 404, text: async () => "" }) });
    s.ASB.Init();
    await s.env.advance(5000);
    assert.equal(s.status(), "업데이트 2026-12-07 · 내장 데이터 (최신 데이터를 불러오지 못함)");
    assert.ok(s.heroNames().length > 0);
});

test("keeps baked data when live data is older", async () => {
    const s = setup({ baked: bakedData("2026-12-25") });
    s.ASB.Init();
    await s.env.advance(5000);
    assert.equal(s.status(), "업데이트 2026-12-25");
    assert.ok(!s.heroNames().includes("새영웅"));
});

test("works without baked data", async () => {
    const s = setup({ baked: undefined });
    s.ASB.Init();
    assert.equal(s.status(), "빌드 데이터를 불러오는 중…");
    await s.env.advance(5000);
    assert.equal(s.status(), "업데이트 2026-12-20");
    assert.ok(s.heroNames().includes("새영웅"));
});

test("without baked data a failed load says so", async () => {
    const s = setup({ baked: undefined, fetch: async () => ({ ok: false, status: 500, text: async () => "" }) });
    s.ASB.Init();
    await s.env.advance(5000);
    assert.equal(s.status(), "빌드 데이터를 불러오지 못했습니다.");
});

test("keeps the hero the player picked when live data arrives", async () => {
    const s = setup({ baked: bakedData("2026-12-07") });
    s.ASB.Init();
    const pick = fixtureData().heroes[3].name_ko;
    s.heroButton(pick).activate();
    await s.env.advance(5000);
    assert.equal(s.status(), "업데이트 2026-12-20");
    assert.ok(s.heroButton(pick).BHasClass("Selected"), "picked hero still selected after re-render");
});

test("live data during a run is applied after the run", async () => {
    const s = setup({ baked: bakedData("2026-12-07") });
    s.ASB.Init();
    s.heroButton(fixtureData().heroes[0].name_ko).activate();
    const row = s.env.context.FindChildTraverse("AsbBuildList").FindChildrenWithClassTraverse("AsbBuildRow")[0];
    row.FindChildrenWithClassTraverse("AsbBuildInfo")[0].activate();
    await s.env.advance(2000);
    assert.ok(s.env.logs.some((l) => /\[ASB-LIVE\] loaded/.test(l)), "live data already arrived");
    assert.ok(!s.heroNames().includes("새영웅"), "lists not redrawn while the run is going");
    await s.env.advance(8000, 50);
    assert.ok(s.heroNames().includes("새영웅"), "applied once the run ended");
    assert.equal(s.status(), "업데이트 2026-12-20");
});

test("extra builds carry a 번외 badge and keep the data order", () => {
    const d = fixtureData();
    d.heroes[0].builds = [
        { id: 1, name: "번외 A", extra: true },
        { id: 2, name: "메타 A", extra: false },
    ];
    const s = setup({ baked: d, fetch: async () => ({ ok: false, status: 404, text: async () => "" }) });
    s.ASB.Init();
    s.heroButton(d.heroes[0].name_ko).activate();
    const rows = s.env.context.FindChildTraverse("AsbBuildList").FindChildrenWithClassTraverse("AsbBuildRow");
    const shown = rows.map((r) => {
        const badge = r.FindChildrenWithClassTraverse("AsbExtraBadge");
        return (badge.length ? "[" + badge[0].text + "] " : "") + r.FindChildrenWithClassTraverse("AsbBuildName")[0].text;
    });
    assert.deepEqual(shown, ["[번외] 번외 A", "메타 A"]);
});
