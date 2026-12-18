import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

function makeEnv(guardResponses = [], rewriteResponse = "A friendly Minecraft adventure awaits!") {
  const values = new Map();
  const calls = [];
  return {
    calls,
    values,
    MOTD_WORKER_TOKEN: "worker-token",
    MOTD_PUBLISH_TOKEN: "publish-token",
    MOTD_RUNTIME_TOKEN: "runtime-token",
    MOTD_STORE: {
      async get(key, type) {
        const value = values.get(key);
        return value === undefined ? null : (type === "json" ? JSON.parse(value) : value);
      },
      async put(key, value) { values.set(key, value); }
    },
    AI: {
      async run(model, input) {
        calls.push({ model, input });
        if (model.includes("llama-guard")) return { response: guardResponses.shift() ?? "SAFE" };
        return { response: rewriteResponse };
      }
    }
  };
}

function post(endpoint, token, text) {
  return new Request("https://worker.example" + endpoint, {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ text, approvedBy: "staff-1" })
  });
}

test("safe short suggestion is returned unchanged", async () => {
  const env = makeEnv(["SAFE"]);
  const response = await worker.fetch(post("/v1/motd/moderate", "worker-token", "Welcome to our server!"), env);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.decision, "allow");
  assert.equal(body.text, "Welcome to our server!");
  assert.equal(body.requiresHumanApproval, true);
  assert.equal(env.calls.length, 1);
});

test("unsafe suggestion is rewritten and checked again", async () => {
  const env = makeEnv(["UNSAFE\nS1", "SAFE"]);
  const response = await worker.fetch(post("/v1/motd/moderate", "worker-token", "unsafe original"), env);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.decision, "rewrite");
  assert.equal(body.text, "A friendly Minecraft adventure awaits!");
  assert.equal(env.calls.length, 3);
});

test("long but safe text is rewritten to the MOTD limit", async () => {
  const env = makeEnv(["SAFE", "SAFE"], "Come build, explore, and have fun together!");
  const response = await worker.fetch(post("/v1/motd/moderate", "worker-token", "x".repeat(180)), env);
  const body = await response.json();
  assert.equal(body.decision, "rewrite");
  assert.ok(body.text.length <= 140);
  assert.equal(env.calls.length, 3);
});

test("unknown model result is routed to review", async () => {
  const env = makeEnv(["maybe safe"]);
  const response = await worker.fetch(post("/v1/motd/moderate", "worker-token", "unclear input"), env);
  const body = await response.json();
  assert.equal(body.decision, "review");
  assert.equal(body.text, "");
});

test("moderation rejects a missing bearer token", async () => {
  const env = makeEnv(["SAFE"]);
  const response = await worker.fetch(post("/v1/motd/moderate", "wrong-token", "hi"), env);
  assert.equal(response.status, 401);
  assert.equal(env.calls.length, 0);
});

test("publish checks the final MOTD and current endpoint returns it", async () => {
  const env = makeEnv(["SAFE"]);
  const published = await worker.fetch(post("/v1/motd/publish", "publish-token", "Welcome, explorers!"), env);
  const publishedBody = await published.json();
  assert.equal(published.status, 200);
  assert.equal(publishedBody.ok, true);
  const current = await worker.fetch(new Request("https://worker.example/v1/motd/current", {
    headers: { authorization: "Bearer runtime-token" }
  }), env);
  assert.equal(current.status, 200);
  assert.equal(await current.text(), "Welcome, explorers!");
});

test("unsafe final publication is rejected and never stored", async () => {
  const env = makeEnv(["UNSAFE S1"]);
  const response = await worker.fetch(post("/v1/motd/publish", "publish-token", "rejected text"), env);
  assert.equal(response.status, 422);
  assert.equal(env.values.size, 0);
});

test("current endpoint is private and empty until something is published", async () => {
  const env = makeEnv();
  const denied = await worker.fetch(new Request("https://worker.example/v1/motd/current"), env);
  assert.equal(denied.status, 401);
  const empty = await worker.fetch(new Request("https://worker.example/v1/motd/current", {
    headers: { authorization: "Bearer runtime-token" }
  }), env);
  assert.equal(empty.status, 204);
});
