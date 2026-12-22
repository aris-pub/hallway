// Run with: node --test tests/
const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

const FUNCTION = path.join(__dirname, "..", "netlify", "functions", "subscribe.js");
const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

let calls;
let verifyAnswer;

function load() {
  delete require.cache[require.resolve(FUNCTION)];
  return require(FUNCTION).handler;
}

function post(fields, headers = {}) {
  return {
    httpMethod: "POST",
    body: new URLSearchParams(fields).toString(),
    headers: { "x-nf-client-connection-ip": "203.0.113.7", ...headers },
  };
}

const resendCalls = () => calls.filter((c) => c.url.startsWith("https://api.resend.com"));
const verifyCalls = () => calls.filter((c) => c.url === SITEVERIFY);

beforeEach(() => {
  calls = [];
  verifyAnswer = { success: true };
  process.env.RESEND_API_KEY = "re_test";
  process.env.RESEND_SEGMENT_ID = "seg_test";
  process.env.TURNSTILE_SECRET_KEY = "turnstile_secret";
  global.fetch = async (url, options = {}) => {
    calls.push({ url, options });
    const body = url === SITEVERIFY ? verifyAnswer : { id: "x" };
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
  };
});

// The function must not reach the network in tests, whichever client it uses.
const https = require("node:https");
const realRequest = https.request;
const { EventEmitter } = require("node:events");
beforeEach(() => {
  https.request = (options, onResponse) => {
    const req = new EventEmitter();
    let body = "";
    req.write = (chunk) => (body += chunk);
    req.end = () => {
      calls.push({ url: `https://${options.hostname}${options.path}`, options: { body } });
      const res = new EventEmitter();
      res.statusCode = 200;
      onResponse(res);
      res.emit("data", JSON.stringify({ id: "x" }));
      res.emit("end");
    };
    return req;
  };
});

afterEach(() => {
  delete global.fetch;
  https.request = realRequest;
});

test("a signup that passes the bot check is added and gets the welcome email", async () => {
  const res = await load()(post({ email: "reader@uni.example", "cf-turnstile-response": "tok" }));

  assert.strictEqual(res.statusCode, 302);
  assert.strictEqual(res.headers.Location, "/subscribed/");
  const urls = resendCalls().map((c) => c.url);
  assert.deepStrictEqual(urls, [
    "https://api.resend.com/contacts",
    "https://api.resend.com/emails",
    "https://api.resend.com/emails",
  ]);
  const contact = JSON.parse(resendCalls()[0].options.body);
  assert.strictEqual(contact.email, "reader@uni.example");
  assert.deepStrictEqual(contact.segments, [{ id: "seg_test" }]);
});

test("the bot check is sent the secret, the answer and the visitor's address", async () => {
  await load()(post({ email: "reader@uni.example", "cf-turnstile-response": "tok" }));

  assert.strictEqual(verifyCalls().length, 1);
  const sent = new URLSearchParams(verifyCalls()[0].options.body);
  assert.strictEqual(sent.get("secret"), "turnstile_secret");
  assert.strictEqual(sent.get("response"), "tok");
  assert.strictEqual(sent.get("remoteip"), "203.0.113.7");
});

test("a signup without a bot check answer adds no one and sends no email", async () => {
  const res = await load()(post({ email: "victim@shop.example" }));

  assert.strictEqual(res.statusCode, 302);
  assert.strictEqual(res.headers.Location, "/subscribe-error/");
  assert.strictEqual(resendCalls().length, 0);
});

test("a signup that fails the bot check adds no one and sends no email", async () => {
  verifyAnswer = { success: false, "error-codes": ["invalid-input-response"] };

  const res = await load()(post({ email: "victim@shop.example", "cf-turnstile-response": "forged" }));

  assert.strictEqual(res.headers.Location, "/subscribe-error/");
  assert.strictEqual(resendCalls().length, 0);
});

test("when the bot check cannot be reached, no one is added", async () => {
  const realFetch = global.fetch;
  global.fetch = async (url, options) => {
    if (url === SITEVERIFY) throw new Error("network down");
    return realFetch(url, options);
  };

  const res = await load()(post({ email: "reader@uni.example", "cf-turnstile-response": "tok" }));

  assert.strictEqual(res.headers.Location, "/subscribe-error/");
  assert.strictEqual(resendCalls().length, 0);
});

test("without the Turnstile secret the function refuses every signup", async () => {
  delete process.env.TURNSTILE_SECRET_KEY;

  const res = await load()(post({ email: "reader@uni.example", "cf-turnstile-response": "tok" }));

  assert.strictEqual(res.statusCode, 500);
  assert.strictEqual(calls.length, 0);
});

test("the hidden field still turns bots away without any call", async () => {
  const res = await load()(post({ email: "a@b.example", "bot-field": "x", "cf-turnstile-response": "tok" }));

  assert.strictEqual(res.headers.Location, "/subscribed/");
  assert.strictEqual(calls.length, 0);
});

test("an invalid address is refused before the bot check", async () => {
  const res = await load()(post({ email: "not-an-address", "cf-turnstile-response": "tok" }));

  assert.strictEqual(res.statusCode, 400);
  assert.strictEqual(calls.length, 0);
});
