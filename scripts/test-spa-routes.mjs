import assert from "node:assert/strict";
import { serveSpaIndex, shouldServeSpa } from "../src/lib/spaRoutes.js";
import { onRequest as openNotebook } from "../functions/notebook.js";
import { onRequest as openPlan } from "../functions/plan/[planId].js";

assert.equal(shouldServeSpa("/login"), true);
assert.equal(shouldServeSpa("/owner"), true);
assert.equal(shouldServeSpa("/owner/downloads"), true);
assert.equal(shouldServeSpa("/owner/cursor"), true);
assert.equal(shouldServeSpa("/register"), true);
assert.equal(shouldServeSpa("/library"), true);
assert.equal(shouldServeSpa("/"), true);
assert.equal(shouldServeSpa("/api/owner-login"), false);
assert.equal(shouldServeSpa("/api/google-token"), false);
assert.equal(shouldServeSpa("/api/mcp"), false);
assert.equal(shouldServeSpa("/.well-known/mcp.json"), false);
assert.equal(shouldServeSpa("/corpus/kjv/Genesis.txt"), false);
assert.equal(shouldServeSpa("/dss/foo"), false);
assert.equal(shouldServeSpa("/sw.js"), false);
assert.equal(shouldServeSpa("/assets/index-abc.js"), false);
assert.equal(shouldServeSpa("/icon-192.png"), false);
assert.equal(shouldServeSpa("/.well-known/assetlinks.json"), false);
assert.equal(shouldServeSpa("/404.html"), false);

const html = "<!doctype html><title>The Truth</title>";
const assets = {
  async fetch(url) {
    const path = new URL(url, "https://thetruth.currentflowconsulting.org").pathname;
    if (path === "/index.html") {
      return new Response(null, { status: 308, headers: { location: "/" } });
    }
    if (path === "/") {
      return new Response(html, { status: 200, headers: { "content-type": "text/html" } });
    }
    return new Response("no", { status: 404 });
  },
};

const res = await serveSpaIndex(assets, "https://thetruth.currentflowconsulting.org");
assert.equal(res.status, 200);
assert.match(await res.text(), /The Truth/);
assert.match(res.headers.get("content-type"), /text\/html/);

for (const [path, onRequest] of [
  ["/notebook", openNotebook],
  ["/plan/studyplan-example", openPlan],
]) {
  const response = await onRequest({
    request: new Request(`https://thetruth.currentflowconsulting.org${path}`),
    env: { ASSETS: assets },
    next: () => new Response("Not found", { status: 404 }),
  });
  assert.equal(response.status, 200, path);
  assert.equal(await response.text(), html, path);
}

console.log("spa routes ok");
