"use strict";

const { test, mock, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const { createEnv, fixtureText, fixtureData, okFetch, RELAY_URL } = require("./harness/panorama.js");

beforeEach(() => mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_800_000_000_000 }));
afterEach(() => mock.timers.reset());

function relayUrl(q) { return RELAY_URL + "#q=" + encodeURIComponent(JSON.stringify(q)); }

function openRelay(env) {
    const view = env.$.CreatePanel("CitadelHTMLPanel", env.root, "");
    const titles = [];
    env.$.RegisterEventHandler("HTMLTitle", view, (panel, title) => {
        if (String(title).startsWith("ASB1|")) titles.push(String(title));
    });
    return { view, titles };
}

function chunksOf(titles, id) {
    return titles.filter((t) => new RegExp("^ASB1\\|" + id + "\\|\\d+/\\d+\\|").test(t));
}

test("builds request answers with header then all chunks", async () => {
    const env = createEnv({ fetch: okFetch(fixtureText()) });
    const { view, titles } = openRelay(env);
    view.SetURL(relayUrl({ v: 1, id: 7, cmd: "builds", chunk: 3800, delay: 20 }));
    await env.advance(2000);

    assert.equal(titles[0], "ASB1|7|s|fetching");
    const header = /^ASB1\|7\|h\|(\d+)_\d+$/.exec(titles[1]);
    assert.ok(header, "second title is the header: " + titles[1]);
    const chunks = chunksOf(titles, 7);
    const n = chunks.length;
    assert.ok(n >= 3, "fixture spans at least 3 chunks, got " + n);
    chunks.forEach((t, i) => assert.ok(t.startsWith("ASB1|7|" + i + "/" + n + "|"), t.slice(0, 20)));
    const payload = chunks.map((t) => t.split("|").slice(3).join("|")).join("");
    assert.equal(payload.length, Number(header[1]));
    assert.ok(!/\s/.test(payload), "payload has no whitespace");
    assert.deepEqual(JSON.parse(payload), fixtureData());
});

test("resend sends only the asked chunks of an earlier answer", async () => {
    const env = createEnv({ fetch: okFetch(fixtureText()) });
    const { view, titles } = openRelay(env);
    view.SetURL(relayUrl({ v: 1, id: 7, cmd: "builds" }));
    await env.advance(2000);
    const first = chunksOf(titles, 7);
    const before = titles.length;

    view.SetURL(relayUrl({ v: 1, id: 8, cmd: "resend", of: 7, parts: [1] }));
    await env.advance(1000);

    assert.deepEqual(titles.slice(before), [first[1]]);
    assert.equal(env.views[0].pageLoads, 1, "the fragment change did not reload the page");
});

test("resend of the chunk shown last still produces an event", async () => {
    const env = createEnv({ fetch: okFetch(fixtureText()) });
    const { view, titles } = openRelay(env);
    view.SetURL(relayUrl({ v: 1, id: 7, cmd: "builds" }));
    await env.advance(2000);
    const first = chunksOf(titles, 7);
    const last = first.length - 1;
    const before = titles.length;

    view.SetURL(relayUrl({ v: 1, id: 9, cmd: "resend", of: 7, parts: [last] }));
    await env.advance(1000);

    assert.deepEqual(titles.slice(before), ["ASB1|7|s|again", first[last]]);
});

test("http error is reported", async () => {
    const env = createEnv({ fetch: async () => ({ ok: false, status: 404, text: async () => "" }) });
    const { view, titles } = openRelay(env);
    view.SetURL(relayUrl({ v: 1, id: 7, cmd: "builds" }));
    await env.advance(1000);

    assert.ok(titles.includes("ASB1|7|e|http_404"), titles.join(" / "));
});
