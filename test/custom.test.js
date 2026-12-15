const test = require("node:test");
const assert = require("node:assert/strict");
const { Custom, customBase, customModels } = require("../app/custom");
const { saveConfig, readKey, credentials } = require("../app/providers");

const base = "https://gateway.example/v1";
const json = (data, status = 200) => Response.json(data, { status });
const reply = (message) => json({ choices: [{ message }] });
const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(s),
  decryptString: (b) => b.toString(),
};
function client(request, overrides = {}, key = "sk-test") {
  return new Custom(
    key,
    {
      base,
      model: "spark-ai",
      preferences: "",
      arm() {},
      cancel() {},
      status() {},
      frame: async () => "data:image/jpeg;base64,AA==",
      act: assert.fail,
      error: assert.fail,
      done: assert.fail,
      ...overrides,
    },
    request,
  );
}

test("base URL is normalised and unsafe forms are refused", () => {
  assert.equal(customBase("https://api.gbai.my/v1/"), "https://api.gbai.my/v1");
  assert.equal(
    customBase(" http://10.10.10.27:4000/v1 "),
    "http://10.10.10.27:4000/v1",
  );
  assert.equal(customBase("ftp://host/v1"), "");
  assert.equal(customBase("https://user:pw@host/v1"), "");
  assert.equal(customBase("https://host/v1?key=secret"), "");
  assert.equal(customBase("not a url"), "");
  assert.equal(customBase(undefined), "");
});

test("saving requires a base URL, keeps the key optional and stores it encrypted", () => {
  const prefs = {
    provider: "custom",
    model: "spark-ai",
    preferences: "",
    base: base + "/",
  };
  assert.throws(
    () => saveConfig({}, { ...prefs, base: "" }, storage, {}),
    /base URL/,
  );
  const noKey = saveConfig({}, prefs, storage, {});
  assert.equal(noKey.customBase, base);
  assert.equal(noKey.customSecret, undefined);
  const withKey = saveConfig({}, { ...prefs, key: "sk-litellm" }, storage, {});
  assert.equal(readKey("custom", withKey, storage, {}), "sk-litellm");
  const env = { OPENSKY_CUSTOM_API_KEY: "from-env" };
  assert.equal(readKey("custom", withKey, storage, env), "from-env");
  assert.deepEqual(credentials(withKey, env).custom, {
    saved: true,
    env: "OPENSKY_CUSTOM_API_KEY",
  });
  // A later save without a base keeps the stored one.
  const again = saveConfig(
    withKey,
    { provider: "custom", model: "spark-ai-fast", preferences: "" },
    storage,
    {},
  );
  assert.equal(again.customBase, base);
});

test("model list comes from the server's /models with the bearer key", async () => {
  let seen;
  const list = await customModels(base, "sk-x", async (url, init) => {
    seen = { url, auth: init.headers.Authorization };
    return json({
      data: [
        { id: "spark-ai-fast" },
        { id: "spark-ai" },
        { id: "bad id!" },
        {},
      ],
    });
  });
  assert.deepEqual(seen, { url: base + "/models", auth: "Bearer sk-x" });
  assert.deepEqual(list, [{ id: "spark-ai" }, { id: "spark-ai-fast" }]);
  await assert.rejects(
    customModels(base, "bad", async () => json({}, 401)),
    /refused/,
  );
  await assert.rejects(
    customModels("nope", "", async () => json({})),
    /base URL/,
  );
});

test("a turn posts screen + text to <base>/chat/completions, runs the tool, then finishes", async () => {
  const calls = [];
  let acted;
  const answers = [
    reply({
      role: "assistant",
      tool_calls: [
        {
          id: "c1",
          type: "function",
          function: {
            name: "desktop",
            arguments: JSON.stringify({
              steps: [{ action: "scroll", dy: 400 }],
            }),
          },
        },
      ],
    }),
    reply({ role: "assistant", content: "Scrolled down." }),
  ];
  await new Promise((resolve, reject) => {
    const c = client(
      async (url, init) => {
        calls.push({ url, init, body: JSON.parse(init.body) });
        return answers.shift();
      },
      {
        act: async (steps) => {
          acted = steps;
          return "ok";
        },
        done: (text) =>
          text === "Scrolled down." ? resolve() : reject(Error(text)),
        error: reject,
      },
    );
    c.ask("scroll down").catch(reject);
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, base + "/chat/completions");
  assert.equal(calls[0].init.headers.Authorization, "Bearer sk-test");
  assert.equal(calls[0].body.model, "spark-ai");
  assert.deepEqual(calls[0].body.chat_template_kwargs, {
    enable_thinking: false,
  });
  const user = calls[0].body.messages.find((m) => m.role === "user");
  assert.ok(user.content.some((p) => p.type === "image_url"));
  assert.equal(calls[0].body.tools[0].function.name, "desktop");
  assert.ok(Array.isArray(acted) && acted.length === 1);
  assert.equal(calls[1].body.messages.at(-2).role, "tool");
  assert.equal(calls[1].body.messages.at(-1).role, "user");
});

test("no Authorization header is sent when no key is set", async () => {
  let headers;
  await new Promise((resolve, reject) => {
    const c = client(
      async (_, init) => {
        headers = init.headers;
        return reply({ role: "assistant", content: "Hi." });
      },
      { done: () => resolve(), error: reject },
      "",
    );
    c.ask("hello").catch(reject);
  });
  assert.equal(headers.Authorization, undefined);
});

test("a missing base URL is reported when connecting", () => {
  assert.throws(() => client(async () => {}, { base: "" }), /base URL/);
});
