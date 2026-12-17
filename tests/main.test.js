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

async function untilDone(s, ms = 12000) {
    for (let t = 0; t < ms; t += 50) {
        const text = s.status();
        if (/미리보기|추가했습니다|이미|못했|없습니다|실패|중단|취소|초과/.test(text)) return text;
        await s.env.advance(50, 50);
    }
    return s.status();
}

function fakeSearch(env, rows) {
    const $ = env.$;
    const results = env.context.FindChildTraverse("HeroBuildList");
    const details = env.context.FindChildTraverse("BuildDetails");
    const state = { rows, favorited: [], used: [] };
    env.context.FindChildTraverse("AsbTabPublicBuilds").SetPanelEvent("onactivate", () => env.context.AddClass("ShowPublicBuilds"));
    env.context.FindChildTraverse("RefreshButton").SetPanelEvent("onactivate", () => {
        results.RemoveAndDeleteChildren();
        state.rows.forEach((result) => {
            const item = $.CreatePanel("Panel", results, "");
            item.AddClass("HeroBuildListItem");
            item.AddClass("PublicBuild");
            const nameLabel = $.CreatePanel("Label", item, "");
            nameLabel.AddClass("BuildName");
            nameLabel.text = result.name;
            const star = $.CreatePanel("Panel", item, "FavoriteIcon");
            star.SetPanelEvent("onactivate", () => { item.AddClass("Favorite"); state.favorited.push(result.id); });
            const use = $.CreatePanel("CitadelButton", item, "", { "class": "Small" });
            use.SetPanelEvent("onactivate", () => { item.AddClass("ActiveBuild"); state.used.push(result.id); });
            item.SetPanelEvent("onactivate", () => {
                if (item.BHasClass("Selected")) {
                    item.RemoveClass("Selected");
                    details.RemoveAndDeleteChildren();
                    return;
                }
                results.Children().forEach((candidate) => candidate.SetHasClass("Selected", candidate === item));
                details.RemoveAndDeleteChildren();
                const buildId = $.CreatePanel("Label", details, "");
                buildId.AddClass("BuildID");
                buildId.text = String(result.id);
            });
        });
    });
    return state;
}

test("same-author builds: an ID search with two results is resolved by the details BuildID", async () => {
    const data = fixtureData();
    data.heroes[0].builds = [
        { id: 743484, name: "전 Pulsar Teru KR(폭탄)", extra: false },
        { id: 770585, name: "전 Pulsar Teru KR(카빈)", extra: false },
    ];
    const s = setup({ baked: data, fetch: () => new Promise(() => {}) });
    const { env } = s;
    const results = env.context.FindChildTraverse("HeroBuildList");
    const game = fakeSearch(env, [
        { id: 770585, name: "Teru(Carbine)" },
        { id: 743484, name: "Teru" },
    ]);
    s.ASB.Init();
    s.heroButton(data.heroes[0].name_ko).activate();
    const rows = () => env.context.FindChildTraverse("AsbBuildList").FindChildrenWithClassTraverse("AsbBuildRow");
    const buttons = (i) => rows()[i].Children().filter((p) => p.paneltype === "CitadelButton");

    const started = Date.now();
    rows()[0].FindChildrenWithClassTraverse("AsbBuildInfo")[0].activate();
    assert.equal(await untilDone(s), "빌드 743484 미리보기", env.logs.join("\n"));
    assert.ok(Date.now() - started < 1500, "skips the wrong result without waiting for the select timeout");
    assert.ok(results.Children()[1].BHasClass("Selected"), "previews the result whose BuildID matches");
    assert.ok(rows()[0].BHasClass("Selected"));

    buttons(1)[1].activate();
    assert.match(await untilDone(s), /빌드 770585 즐겨찾기에 추가했습니다/, env.logs.join("\n"));
    assert.deepEqual(game.favorited, [770585]);

    buttons(0)[0].activate();
    await env.advance(6000, 50);
    assert.deepEqual(game.used, [743484], env.logs.join("\n"));
});

test("favorite of a single search result does not select it", async () => {
    const data = fixtureData();
    data.heroes[0].builds = [{ id: 770585, name: "카빈", extra: false }];
    const s = setup({ baked: data, fetch: () => new Promise(() => {}) });
    const { env } = s;
    const results = env.context.FindChildTraverse("HeroBuildList");
    const game = fakeSearch(env, [{ id: 770585, name: "Teru(Carbine)" }]);
    s.ASB.Init();
    s.heroButton(data.heroes[0].name_ko).activate();
    const row = env.context.FindChildTraverse("AsbBuildList").FindChildrenWithClassTraverse("AsbBuildRow")[0];
    row.Children().filter((p) => p.paneltype === "CitadelButton")[1].activate();
    assert.match(await untilDone(s), /빌드 770585 즐겨찾기에 추가했습니다/, env.logs.join("\n"));
    assert.deepEqual(game.favorited, [770585]);
    assert.ok(!results.Children()[0].BHasClass("Selected"), "single result is favorited without selecting it");
});

test("same-author builds: the other build shown first does not stall the next run", async () => {
    const data = fixtureData();
    data.heroes[0].builds = [
        { id: 743484, name: "전 Pulsar Teru KR(폭탄)", extra: false },
        { id: 770585, name: "전 Pulsar Teru KR(카빈)", extra: false },
    ];
    const s = setup({ baked: data, fetch: () => new Promise(() => {}) });
    const { env } = s;
    const results = env.context.FindChildTraverse("HeroBuildList");
    fakeSearch(env, [
        { id: 743484, name: "Teru" },
        { id: 770585, name: "Teru(Carbine)" },
    ]);
    s.ASB.Init();
    s.heroButton(data.heroes[0].name_ko).activate();
    const info = (i) => env.context.FindChildTraverse("AsbBuildList").FindChildrenWithClassTraverse("AsbBuildInfo")[i];

    info(0).activate();
    assert.equal(await untilDone(s), "빌드 743484 미리보기", env.logs.join("\n"));

    const started = Date.now();
    info(1).activate();
    assert.equal(await untilDone(s), "빌드 770585 미리보기", env.logs.join("\n"));
    assert.ok(Date.now() - started < 1500, "took " + (Date.now() - started) + "ms");
    assert.ok(results.Children()[1].BHasClass("Selected"));
});

test("a single result with another ID is neither previewed nor used", async () => {
    const data = fixtureData();
    data.heroes[0].builds = [{ id: 743484, name: "폭탄", extra: false }];
    const s = setup({ baked: data, fetch: () => new Promise(() => {}) });
    const { env } = s;
    const game = fakeSearch(env, [{ id: 743485, name: "Teru" }]);
    s.ASB.Init();
    s.heroButton(data.heroes[0].name_ko).activate();
    const row = env.context.FindChildTraverse("AsbBuildList").FindChildrenWithClassTraverse("AsbBuildRow")[0];

    row.FindChildrenWithClassTraverse("AsbBuildInfo")[0].activate();
    assert.match(await untilDone(s), /빌드 743484 검색 결과의 빌드ID를 확인하지 못했습니다/, env.logs.join("\n"));
    assert.ok(!row.BHasClass("Selected"), "does not mark the wrong ID as previewed");

    row.Children().filter((p) => p.paneltype === "CitadelButton")[0].activate();
    assert.match(await untilDone(s), /빌드ID를 확인하지 못했습니다/);
    assert.deepEqual(game.used, []);
});
