"use strict";

const { test, mock, before, after, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { createEnv, okFetch, fixtureData, PYTHON } = require("./harness/panorama.js");

const ROOT = path.resolve(__dirname, "..");
const SCRIPTS = ["mod/src/panorama/scripts/asb/asb_live.js", "mod/src/panorama/scripts/asb/asb_main.js"];
const READ = `
import json, os, sys, zipfile
sys.path.insert(0, os.path.join(sys.argv[1], "tools"))
import package, vpk
out = sys.argv[2]
package.package(out)
result = {}
for name in (package.ZIP, package.OFFLINE_ZIP):
    with zipfile.ZipFile(os.path.join(out, name)) as z:
        z.extract(package.PAK, os.path.join(out, "unzipped", name))
        listing = z.namelist()
    pak = os.path.join(out, "unzipped", name, package.PAK)
    entries, data_start = vpk.read_index(pak)
    block = package.data_block(vpk.read_file(pak, entries[package.DATA_PATH], data_start))
    result[name] = {"files": listing, "data": block.decode("utf-8")}
print(json.dumps(result))
`;

let dir, built, data;

before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "asb-package-"));
    const res = spawnSync(PYTHON, ["-I", "-c", READ, ROOT, dir], { encoding: "utf8" });
    assert.equal(res.status, 0, res.stderr || res.stdout);
    built = JSON.parse(res.stdout.trim().split("\n").pop());
    data = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "builds.json"), "utf8"));
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

beforeEach(() => mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_800_000_000_000 }));
afterEach(() => mock.timers.reset());

function boot(zipName) {
    const live = fixtureData();
    live.post_updated = "2099-01-01";
    const env = createEnv({ fetch: okFetch(JSON.stringify(live)) });
    ["AsbStatus", "AsbHeroList", "AsbBuildList", "SearchTextEntry", "HeroBuildList", "BuildDetails", "RefreshButton", "ClearSearchButton", "AsbTabMyBuilds", "AsbTabPublicBuilds"]
        .forEach((id) => env.$.CreatePanel(id === "AsbStatus" ? "Label" : "Panel", env.context, id));
    const dataFile = path.join(dir, zipName + ".js");
    fs.writeFileSync(dataFile, built[zipName].data);
    const ASB = env.loadScript([dataFile].concat(SCRIPTS)).ASB;
    ASB.Init();
    return { env, status: () => env.context.FindChildTraverse("AsbStatus").text };
}

test("both zips hold the mod VPK", () => {
    assert.deepEqual(built["ete-meta-build.zip"].files, ["pak90_dir.vpk"]);
    assert.deepEqual(built["ete-meta-build-offline.zip"].files, ["pak90_dir.vpk"]);
    assert.ok(fs.existsSync(path.join(dir, "pak90_dir.vpk")), "standalone VPK for the release is the regular one");
});

test("the regular release has no build data and loads it online", async () => {
    assert.doesNotMatch(built["ete-meta-build.zip"].data, /"heroes"/);
    const s = boot("ete-meta-build.zip");
    assert.equal(s.status(), "빌드 데이터를 불러오는 중…");
    await s.env.advance(5000);
    assert.equal(s.env.views.length, 1);
    assert.equal(s.status(), "업데이트 2099-01-01");
});

test("the offline release carries the build data and never goes online", async () => {
    const s = boot("ete-meta-build-offline.zip");
    assert.equal(s.status(), "업데이트 " + data.post_updated + " · 오프라인 버전");
    await s.env.advance(5000);
    assert.equal(s.env.views.length, 0, "no web view is opened");
    assert.equal(s.status(), "업데이트 " + data.post_updated + " · 오프라인 버전");
    assert.ok(s.env.context.FindChildTraverse("AsbHeroList").Children().length > 0);
});
