"use strict";

const { test, mock, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const { createEnv, fixtureData, okFetch } = require("./harness/panorama.js");

const LIVE = "mod/src/panorama/scripts/asb/asb_live.js";

beforeEach(() => mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_800_000_000_000 }));
afterEach(() => mock.timers.reset());

function setup(opts) {
    const env = createEnv(opts);
    const live = env.loadScript(LIVE).ASB_LIVE;
    const host = env.$.CreatePanel("Panel", env.context, "Host");
    const results = [];
    return { env, live, host, results, load: () => live.Load(host, (r) => results.push(r)) };
}

function lastQuery(view) {
    const url = view.urls[view.urls.length - 1];
    return JSON.parse(decodeURIComponent(url.slice(url.indexOf("#q=") + 3)));
}

test("loads and validates live data", async () => {
    const s = setup();
    s.load();
    await s.env.advance(5000);
    assert.equal(s.results.length, 1);
    assert.equal(s.results[0].ok, true, s.results[0].reason);
    assert.equal(s.results[0].cached, false);
    assert.deepEqual(s.results[0].data, fixtureData());
    assert.equal(s.env.views[0].IsValid(), false, "web view removed after use");
});

test("ignores duplicate titles", async () => {
    const s = setup({ faults: { duplicateTitles: true } });
    s.load();
    await s.env.advance(5000);
    assert.equal(s.results.length, 1);
    assert.equal(s.results[0].ok, true, s.results[0].reason);
});

test("retries when the first SetURL is ignored", async () => {
    const s = setup({ faults: { ignoreSetUrlCount: 1 } });
    s.load();
    await s.env.advance(8000);
    assert.equal(s.results.length, 1);
    assert.equal(s.results[0].ok, true, s.results[0].reason);
    assert.equal(s.env.views[0].urls.length, 2);
});

test("recovers a dropped chunk with resend", async () => {
    const s = setup({ faults: { dropChunk: { index: 1, times: 1 } } });
    s.load();
    await s.env.advance(10000);
    assert.equal(s.results.length, 1);
    assert.equal(s.results[0].ok, true, s.results[0].reason);
    assert.deepEqual(s.results[0].data, fixtureData());
    const q = lastQuery(s.env.views[0]);
    assert.equal(q.cmd, "resend");
    assert.deepEqual(q.parts, [1]);
});

test("fails on relay error", async () => {
    const s = setup({ fetch: async () => ({ ok: false, status: 404, text: async () => "" }) });
    s.load();
    await s.env.advance(5000);
    assert.equal(s.results.length, 1);
    assert.equal(s.results[0].ok, false);
    assert.match(s.results[0].reason, /http_404/);
});

test("fails after the total timeout", async () => {
    const s = setup({ faults: { neverRespond: true } });
    s.load();
    await s.env.advance(19000, 50);
    assert.equal(s.results.length, 0, "still waiting before 20 s");
    await s.env.advance(2000, 50);
    assert.equal(s.results.length, 1);
    assert.equal(s.results[0].ok, false);
    assert.match(s.results[0].reason, /timeout/);
});

test("rejects data that is not schema 2", async () => {
    const bad = fixtureData();
    bad.schema = 3;
    const s = setup({ fetch: okFetch(JSON.stringify(bad)) });
    s.load();
    await s.env.advance(5000);
    assert.equal(s.results.length, 1);
    assert.equal(s.results[0].ok, false);
    assert.match(s.results[0].reason, /schema/);
});

test("second load within TTL uses the cache", async () => {
    const s = setup();
    s.load();
    await s.env.advance(5000);
    await s.env.advance(60000, 1000);
    s.load();
    await s.env.advance(1000);
    assert.equal(s.results.length, 2);
    assert.equal(s.results[1].ok, true);
    assert.equal(s.results[1].cached, true);
    assert.deepEqual(s.results[1].data, fixtureData());
    assert.equal(s.env.views.length, 1);
});

test("load after the TTL fetches again", async () => {
    const s = setup();
    s.load();
    await s.env.advance(5000);
    await s.env.advance(601000, 1000);
    s.load();
    await s.env.advance(5000);
    assert.equal(s.results.length, 2);
    assert.equal(s.results[1].cached, false);
    assert.equal(s.env.views.length, 2);
});

test("stops quietly when host panel is gone", async () => {
    const s = setup();
    s.load();
    await s.env.advance(1050);
    assert.ok(s.env.views[0].titles.some((t) => /^ASB1\|1\|0\//.test(t)), "transfer under way");
    assert.equal(s.results.length, 0, "not finished yet");
    s.host.DeleteAsync(0);
    await s.env.advance(21000, 50);
    assert.equal(s.results.length, 0);
});

test("choose keeps baked data when live is older", () => {
    const { live } = setup();
    const newer = fixtureData();
    const older = fixtureData();
    older.post_updated = "2026-12-01";
    assert.equal(live.Choose(newer, older), newer);
    assert.equal(live.Choose(older, newer), newer);
    assert.equal(live.Choose(null, newer), newer);
    const invalid = fixtureData();
    invalid.heroes = [];
    assert.equal(live.Choose(older, invalid), older);
});

test("validate follows package.load_data rules", () => {
    const { live } = setup();
    assert.equal(live.Validate(fixtureData()), null);
    const cases = [
        (d) => { d.schema = 1; },
        (d) => { d.heroes = []; },
        (d) => { d.post_updated = "12/09/2026"; },
        (d) => { delete d.heroes[0].name_ko; },
        (d) => { d.heroes[0].name_ko = 5; },
        (d) => { d.heroes[0].note = { text: "x" }; },
        (d) => { d.heroes[0].builds = null; },
        (d) => { d.heroes[0].builds[0].id = "748747"; },
        (d) => { d.heroes[0].builds[0].id = 1.5; },
        (d) => { d.heroes[0].builds[0].name = 5; },
    ];
    cases.forEach((change, i) => {
        const d = fixtureData();
        change(d);
        assert.equal(typeof live.Validate(d), "string", "case " + i);
    });
    assert.equal(typeof live.Validate(null), "string");
});
