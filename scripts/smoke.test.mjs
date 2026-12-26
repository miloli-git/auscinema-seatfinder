import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runSmoke } from "./smoke.ts";

const SEAT = { id: "A1", name: "A1", rowLabel: "A", row: 0, col: 0, status: "available", areaId: "a" };

/** Four fake chains that record every one built and every call made. */
function fakes(broken = []) {
  const calls = [];
  const make = (chain) => () => {
    calls.push(`${chain} built`);
    return {
      chain,
      async listCinemas() {
        calls.push(`${chain} cinemas`);
        if (broken.includes(chain)) throw new Error("403 Forbidden");
        return [{ id: "1", chain, name: "Sydney" }];
      },
      async listSessions() {
        calls.push(`${chain} sessions`);
        return [{ id: "s1", chain, cinemaId: "1", movieName: "Film", seatAllocation: true }];
      },
      async getSeatMap() {
        calls.push(`${chain} seat map`);
        return { chain, sessionId: "s1", areas: [{ id: "a", name: "A", kind: "standard" }], seats: [SEAT] };
      },
    };
  };
  const adapters = Object.fromEntries(["event", "hoyts", "reading", "village"].map((c) => [c, make(c)]));
  return { adapters, calls, asked: () => [...new Set(calls.map((c) => c.split(" ")[0]))].sort() };
}

async function smoke(args, broken, env = {}) {
  const { adapters, calls, asked } = fakes(broken);
  const lines = [];
  const code = await runSmoke(args, adapters, (line) => lines.push(line), env);
  return { code, calls, asked: asked(), text: lines.join("\n") };
}

test("no option asks all four chains", async () => {
  const run = await smoke([]);
  assert.equal(run.code, 0, run.text);
  assert.deepEqual(run.asked, ["event", "hoyts", "reading", "village"]);
  assert.match(run.text, /^4\/4 passed$/m);
});

test("only the chosen chains are built and asked", async () => {
  const run = await smoke(["--chains=event,hoyts"]);
  assert.equal(run.code, 0, run.text);
  assert.deepEqual(run.asked, ["event", "hoyts"]);
  assert.match(run.text, /^PASS event - /m);
  assert.match(run.text, /^PASS hoyts - /m);
  assert.match(run.text, /^2\/2 passed$/m);
  assert.deepEqual((await smoke(["--chains=reading,village"])).asked, ["reading", "village"]);
});

test("one failed chain fails the run and the other still reports", async () => {
  const run = await smoke(["--chains=reading,village"], ["reading"]);
  assert.equal(run.code, 1);
  assert.match(run.text, /^FAIL reading - 403 Forbidden$/m);
  assert.match(run.text, /^PASS village - /m);
  assert.match(run.text, /^1\/2 passed$/m);
});

const REFUSED = [
  [["--chains=event,odeon"], /unknown chain "odeon"/],
  [["--chains=Event"], /unknown chain "Event"/],
  [["--chains=constructor"], /unknown chain "constructor"/],
  [["--chains="], /empty chain name/],
  [["--chains=event,"], /empty chain name/],
  [["--chains=event,event"], /"event" is listed twice/],
  [["--chains=event", "--chains=hoyts"], /more than once/],
  [["--chains", "event"], /unknown argument "--chains"/],
  [["--chain=event"], /unknown argument "--chain=event"/],
];

for (const [args, message] of REFUSED) {
  test(`refuses ${args.join(" ")} before asking anyone`, async () => {
    const run = await smoke(args);
    assert.equal(run.code, 1);
    assert.match(run.text, /^smoke not started: /);
    assert.match(run.text, message);
    assert.deepEqual(run.calls, []);
  });
}

for (const [value, command] of [
  ["event", "--chains=event"],
  ["true", "--chains=<names>"],
]) {
  test(`refuses an option that npm kept for itself (${value})`, async () => {
    const run = await smoke([], [], { npm_config_chains: value });
    assert.equal(run.code, 1);
    assert.equal(run.text.split(": ").at(-1), `npm run smoke -- ${command}`);
    assert.deepEqual(run.calls, []);
  });
}

test("the command itself exits 1 on a bad name or a swallowed option", () => {
  const script = fileURLToPath(new URL("./smoke.ts", import.meta.url));
  // Without fetch, a mistake here could still never reach a chain.
  const noNetwork = "data:text/javascript,globalThis.fetch=()=>{throw new Error('no network in tests')}";
  const run = (args, env) =>
    spawnSync(process.execPath, ["--import", noNetwork, script, ...args], {
      encoding: "utf8",
      env: { ...process.env, ...env },
    });
  const badName = run(["--chains=odeon"], {});
  assert.equal(badName.status, 1, badName.stderr);
  assert.match(badName.stdout, /^smoke not started: unknown chain "odeon"/);
  const swallowed = run([], { npm_config_chains: "event" });
  assert.equal(swallowed.status, 1, swallowed.stderr);
  assert.match(swallowed.stdout, /^smoke not started: npm took --chains for itself/);
});
