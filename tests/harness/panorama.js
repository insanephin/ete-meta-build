"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..", "..");
const RELAY_URL = "https://insanephin.github.io/ete-meta-build/relay.html";
const RELAY_FILE = path.join(ROOT, "docs", "relay.html");
const FIXTURE = path.join(__dirname, "..", "fixtures", "builds.json");

function fixtureText() { return fs.readFileSync(FIXTURE, "utf8"); }
function fixtureData() { return JSON.parse(fixtureText()); }
function okFetch(text) { return async () => ({ ok: true, status: 200, text: async () => text }); }

function relayScript() {
    const m = /<script>([\s\S]*)<\/script>/.exec(fs.readFileSync(RELAY_FILE, "utf8"));
    if (!m) throw new Error("no <script> in docs/relay.html");
    return m[1];
}

class Panel {
    constructor(type, parent, id) {
        this.paneltype = type;
        this.id = id || "";
        this.parent = parent || null;
        this.children = [];
        this.classes = new Set();
        this.attrs = {};
        this.style = {};
        this.handlers = {};
        this.valid = true;
        if (parent) parent.children.push(this);
    }
    IsValid() { return this.valid; }
    GetParent() { return this.parent; }
    DeleteAsync() {
        const kill = (p) => { p.valid = false; p.children.forEach(kill); };
        kill(this);
        if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
    }
    AddClass(c) { this.classes.add(c); }
    RemoveClass(c) { this.classes.delete(c); }
    BHasClass(c) { return this.classes.has(c); }
    SetHasClass(c, on) { if (on) this.classes.add(c); else this.classes.delete(c); }
    SetAttributeString(k, v) { this.attrs[k] = String(v); }
    GetAttributeString(k, def) { return k in this.attrs ? this.attrs[k] : def; }
    Children() { return this.children.slice(); }
    FindChild(id) { return this.children.find((c) => c.id === id) || null; }
    FindChildrenWithClassTraverse(cls) {
        const out = [];
        const walk = (p) => p.children.forEach((c) => { if (c.classes.has(cls)) out.push(c); walk(c); });
        walk(this);
        return out;
    }
    RemoveAndDeleteChildren() { this.children.slice().forEach((c) => c.DeleteAsync(0)); }
    SetPanelEvent(ev, fn) { this.events = this.events || {}; this.events[ev] = fn; }
    activate() { if (this.events && this.events.onactivate) this.events.onactivate(); }
    click() { this.emit("Activated"); this.activate(); }
    FindChildTraverse(id) {
        for (const c of this.children) {
            if (c.id === id) return c;
            const hit = c.FindChildTraverse(id);
            if (hit) return hit;
        }
        return null;
    }
    emit(ev, ...args) {
        if (!this.valid) return;
        (this.handlers[ev] || []).forEach((fn) => fn(this, ...args));
    }
}

class HtmlView extends Panel {
    constructor(env, parent, id) {
        super("CitadelHTMLPanel", parent, id);
        this.env = env;
        this.urls = [];
        this.titles = [];
        this.pageLoads = 0;
        this.page = null;
        this.currentTitle = "";
    }

    SetURL(url) {
        url = String(url);
        this.urls.push(url);
        const f = this.env.faults;
        if (f.ignoreSetUrlCount > 0) { f.ignoreSetUrlCount--; return; }
        setTimeout(() => {
            if (!this.valid) return;
            this.emit("HTMLStartRequest", url, null);
            this.emit("HTMLURLChanged", url);
            if (f.neverRespond) return;
            const hashAt = url.indexOf("#");
            const base = hashAt < 0 ? url : url.slice(0, hashAt);
            const hash = hashAt < 0 ? "" : url.slice(hashAt);
            if (this.page && this.page.base === base) {
                this.page.location.hash = hash;
                this.page.hashListeners.forEach((fn) => fn());
                return;
            }
            this.page = null;
            if (base === RELAY_URL) this.load(base, hash);
        }, 1);
    }

    setTitle(raw) {
        const t = String(raw).replace(/\s+/g, " ").trim();
        if (t === this.currentTitle) return;
        this.currentTitle = t;
        const drop = this.env.faults.dropChunk;
        if (drop && drop.times > 0 && new RegExp("^ASB1\\|\\d+\\|" + drop.index + "/").test(t)) {
            drop.times--;
            return;
        }
        this.titles.push(t);
        this.emit("HTMLTitle", t);
        if (this.env.faults.duplicateTitles) this.emit("HTMLTitle", t);
    }

    load(base, hash) {
        this.pageLoads++;
        const view = this;
        const page = { base, location: { hash }, hashListeners: [] };
        this.page = page;
        const document = {
            get title() { return view.currentTitle; },
            set title(s) { if (view.page === page && view.valid) view.setTitle(s); },
        };
        const window = { addEventListener: (ev, fn) => { if (ev === "hashchange") page.hashListeners.push(fn); } };
        this.setTitle("ASB relay");
        vm.runInNewContext(relayScript(), {
            document, window, location: page.location,
            setTimeout: (fn, ms) => setTimeout(fn, ms),
            fetch: (...a) => this.env.fetch(...a),
            Date, JSON, Promise, String, Number, Math, Array, decodeURIComponent,
        });
    }
}

function createEnv(opts = {}) {
    const env = {
        fetch: opts.fetch || okFetch(fixtureText()),
        faults: Object.assign({ ignoreSetUrlCount: 0, duplicateTitles: false, dropChunk: null, neverRespond: false }, opts.faults),
        views: [],
        logs: [],
    };
    env.root = new Panel("Panel", null, "Root");
    env.context = new Panel("CitadelHeroBuildsSelector", env.root, "Context");
    env.$ = {
        Msg: (m) => env.logs.push(String(m)),
        Schedule: (seconds, fn) => setTimeout(fn, Math.round(seconds * 1000)),
        GetContextPanel: () => env.context,
        CreatePanel: (type, parent, id, props) => {
            let p;
            if (type === "CitadelHTMLPanel") {
                p = new HtmlView(env, parent, id);
                env.views.push(p);
            } else {
                p = new Panel(type, parent, id);
            }
            if (props && props.text !== undefined) p.text = props.text;
            if (props && props["class"]) String(props["class"]).split(/\s+/).forEach((c) => p.AddClass(c));
            return p;
        },
        RegisterEventHandler: (ev, panel, fn) => { (panel.handlers[ev] = panel.handlers[ev] || []).push(fn); },
        DispatchEvent: (ev, panel) => { if (ev === "Activated" && panel) panel.click(); },
    };
    env.loadScript = (files, globals = {}) => {
        const sandbox = vm.createContext(Object.assign({ $: env.$, Date, JSON, Math, Number, String, Array, Object, encodeURIComponent, decodeURIComponent }, globals));
        [].concat(files).forEach((file) => {
            vm.runInContext(fs.readFileSync(path.resolve(ROOT, file), "utf8"), sandbox, { filename: file });
        });
        return sandbox;
    };
    env.advance = async (ms, step = 5) => {
        const { mock } = require("node:test");
        for (let t = 0; t < ms; t += step) {
            mock.timers.tick(step);
            for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
        }
    };
    return env;
}

function addTabBar(env, ASB) {
    const $ = env.$;
    const bar = $.CreatePanel("Panel", env.context, "", { "class": "HeroSelectorTabContainer" });
    env.filterCalls = [];
    env.setTabFilter = (tab) => {
        env.filterCalls.push(tab);
        env.context.SetHasClass("ShowMyBuilds", tab === 1);
        env.context.SetHasClass("ShowPublicBuilds", tab === 2);
    };
    const my = $.CreatePanel("Panel", bar, "AsbTabMyBuilds", { "class": "MyBuilds HeroSelectorTab" });
    my.SetPanelEvent("onactivate", () => env.setTabFilter(1));
    const pub = $.CreatePanel("Panel", bar, "AsbTabPublicBuilds", { "class": "PublicBuilds HeroSelectorTab" });
    pub.SetPanelEvent("onactivate", () => env.setTabFilter(2));
    const ours = $.CreatePanel("Panel", bar, "AsbTabCommunity", { "class": "AsbTab HeroSelectorTab" });
    ours.SetPanelEvent("onactivate", () => ASB.ShowCommunity());
    return { bar, my, pub, ours };
}

function addTabMod(env, tabs, { startOn = false } = {}) {
    const mod = { on: false };
    mod.tab = env.$.CreatePanel("Panel", tabs.bar, "", { "class": "OtherModTab" });
    mod.tab.SetPanelEvent("onactivate", () => {
        if (mod.on) return;
        mod.on = true;
        env.context.SetHasClass("ShowPublicBuilds", true);
        env.context.SetHasClass("ShowMyBuilds", false);
    });
    [[tabs.my, 1], [tabs.pub, 2]].forEach(([panel, tab]) => {
        panel.SetPanelEvent("onactivate", () => {
            mod.on = false;
            env.setTabFilter(tab);
        });
    });
    if (startOn) mod.tab.activate();
    return mod;
}

const PYTHON = process.platform === "win32" ? "python" : "python3";

module.exports = { createEnv, addTabBar, addTabMod, fixtureText, fixtureData, okFetch, RELAY_URL, PYTHON };
