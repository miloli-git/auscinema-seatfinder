/** Runs scripts/deploy.sh against a throwaway git "server", with ssh and docker replaced by scripts/fakes. */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPTS = fileURLToPath(new URL(".", import.meta.url));
const IMAGE = "ghcr.io/miloli-git/auscinema-seatfinder";
// Reserved name: if the real ssh ever ran, it could not reach a machine.
const HOST = "someone@server.invalid";

// On Windows a bare `bash` can be WSL, so take the one that ships with Git.
const BASH =
  process.platform === "win32"
    ? resolve(execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim(), "../../../usr/bin/bash.exe")
    : "bash";
const posix = (path) =>
  process.platform === "win32" ? path.replace(/^(\w):/, (_, d) => `/${d.toLowerCase()}`).replaceAll("\\", "/") : path;

const PREFIX = `export PATH="${posix(join(SCRIPTS, "fakes"))}:/usr/bin:$PATH"; `;
const bash = (command, env = {}) =>
  spawnSync(BASH, ["-c", PREFIX + command], { encoding: "utf8", env: { ...process.env, ...env } });

for (const tool of ["ssh", "docker", "sleep"]) {
  const found = bash(`command -v ${tool}; bash -c 'command -v ${tool}'`).stdout.trim().split("\n");
  const fake = posix(join(SCRIPTS, "fakes", tool));
  assert.deepEqual(found, [fake, fake], `the real ${tool} would be used, so nothing here may run`);
}

const folders = [];
after(() => folders.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const [, IMAGE_TAG] = readFileSync(join(SCRIPTS, "../deploy/docker-compose.yml"), "utf8").match(
  /seatfinder-api:(\$\{SEATFINDER_VERSION.*\})"/,
);

/** A server with a checkout at `main`, running hand-built images, and tags to deploy. */
function server({ project = "deploy" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "sf-deploy-"));
  folders.push(dir);
  const [origin, checkout, state] = ["origin", "checkout", "state"].map((name) => join(dir, name));
  const git = (cwd, ...args) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "core.autocrlf=false", ...args], {
      cwd,
      encoding: "utf8",
    }).trim();
  const release = (version, { compose = `image: x:${IMAGE_TAG}`, tag = `v${version}` } = {}) => {
    writeFileSync(join(origin, "package.json"), `{\n  "version": "${version}"\n}\n`);
    writeFileSync(join(origin, "deploy/docker-compose.yml"), `${compose}\n`);
    git(origin, "add", "-A");
    git(origin, "commit", "-qm", tag);
    git(origin, "tag", tag);
  };

  mkdirSync(join(origin, "deploy"), { recursive: true });
  mkdirSync(join(state, "containers"), { recursive: true });
  git(origin, "init", "-q", "-b", "main");
  writeFileSync(join(origin, "deploy/api.Dockerfile"), "FROM scratch\n");
  writeFileSync(join(origin, "deploy/web.Dockerfile"), "FROM scratch\n");
  release("1.0.0", { compose: "build: ." });
  writeFileSync(join(origin, "after.txt"), "work since 1.0.0\n");
  git(origin, "add", "-A");
  git(origin, "commit", "-qm", "work since 1.0.0");
  git(dir, "clone", "-q", "origin", "checkout");
  release("1.1.0");
  release("1.2.0");
  release("1.3.0", { tag: "v1.3.1" });
  release("1.4.0");

  writeFileSync(join(checkout, "deploy/.env"), "POSTGRES_PASSWORD=keep-me\n");
  mkdirSync(join(checkout, "deploy/refdata"));
  writeFileSync(join(checkout, "deploy/refdata/cinemas.au.json"), "[]");
  for (const name of ["api", "web", "refresh"]) writeFileSync(join(state, "containers", name), `deploy-${name}\n`);
  writeFileSync(join(state, "images"), "deploy-api\ndeploy-web\ndeploy-refresh\n");

  const read = (path) => (existsSync(path) ? readFileSync(path, "utf8") : "");
  return {
    flag: (name) => writeFileSync(join(state, name), ""),
    unflag: (name) => rmSync(join(state, name)),
    head: () => git(checkout, "rev-parse", "HEAD"),
    commitOf: (ref) => git(origin, "rev-parse", ref),
    log: (name) => read(join(state, name)),
    file: (name) => read(join(checkout, name)),
    edit: (name, text) => writeFileSync(join(checkout, name), text),
    pull: (ref) => git(checkout, "fetch", "-q", "--tags") + git(checkout, "merge", "-q", "--ff-only", ref),
    /** Runs a command as the owner would, in deploy/ on the server. */
    onServer: (command) => {
      const run = bash(`cd "${posix(join(checkout, "deploy"))}" && ${command}`, {
        FAKE_STATE: posix(state),
        FAKE_PROJECT: project,
        SEATFINDER_VERSION: "",
      });
      assert.equal(run.status, 0, run.stdout + run.stderr);
    },
    running: () => ["api", "refresh", "web"].map((name) => read(join(state, "containers", name)).trim()),
    deploy: (version) => {
      const run = bash(`exec bash "${posix(join(SCRIPTS, "deploy.sh"))}" ${version}`, {
        FAKE_STATE: posix(state),
        SEATFINDER_HOST: HOST,
        SEATFINDER_PATH: posix(checkout),
        SEATFINDER_HEALTH_TIMEOUT: "1",
        SEATFINDER_PROJECT: project === "deploy" ? "" : project,
        FAKE_PROJECT: project,
      });
      return { status: run.status, out: run.stdout + run.stderr };
    },
  };
}
const imagesOf = (version) => [`${IMAGE}-api:${version}`, `${IMAGE}-api:${version}`, `${IMAGE}-web:${version}`];

test("puts api, refresh and web on the version and keeps the server's own files", () => {
  const s = server();
  const { status, out } = s.deploy("1.1.0");
  assert.equal(status, 0, out);
  assert.match(out, /api, web and refresh all report 1\.1\.0/);
  assert.deepEqual(s.running(), imagesOf("1.1.0"));
  assert.equal(s.head(), s.commitOf("v1.1.0"));
  assert.equal(s.log("ssh.log"), `${HOST}\n`);
  assert.equal(s.file("deploy/.env"), "POSTGRES_PASSWORD=keep-me\n");
  assert.equal(s.file("deploy/refdata/cinemas.au.json"), "[]");
  assert.doesNotMatch(s.log("docker.log"), /\bdown\b|prune|--remove-orphans|\bbuild\b(?<!--no-build)/);
});

test("a second run of the same deploy recreates nothing", () => {
  const s = server();
  s.deploy("1.1.0");
  const before = [s.log("recreated.log"), s.log("images"), s.file("deploy/.deployed"), s.head()];
  const { status, out } = s.deploy("v1.1.0");
  assert.equal(status, 0, out);
  assert.deepEqual([s.log("recreated.log"), s.log("images"), s.file("deploy/.deployed"), s.head()], before);
});

test("builds the tag on the server when the pull is refused", () => {
  const s = server();
  s.flag("refuse-pull");
  const { status, out } = s.deploy("1.1.0");
  assert.equal(status, 0, out);
  assert.match(out, /could not pull .*-api:1\.1\.0, building it from v1\.1\.0/);
  assert.deepEqual(s.running(), imagesOf("1.1.0"));
});

for (const service of ["api", "web", "refresh"]) {
  test(`fails and prints the way back when ${service} is not healthy`, () => {
    const s = server();
    s.deploy("1.1.0");
    s.flag(`broken-${service}-1.2.0`);
    const { status, out } = s.deploy("1.2.0");
    assert.equal(status, 1, out);
    assert.match(out, new RegExp(`1\\.2\\.0 is not healthy:.*${service}=no answer`));
    assert.match(out, /SEATFINDER_HOST=\S+ SEATFINDER_PATH=\S+ bash scripts\/deploy\.sh 1\.1\.0\n/);

    // Trying the broken version again must not make it the version to go back to.
    assert.match(s.deploy("1.2.0").out, /deploy\.sh 1\.1\.0\n/);

    const back = s.deploy("1.1.0");
    assert.equal(back.status, 0, back.out);
    assert.deepEqual(s.running(), imagesOf("1.1.0"));
  });
}

for (const service of ["api", "web", "refresh"]) {
  test(`fails when ${service} answers but keeps restarting`, () => {
    const s = server();
    s.deploy("1.1.0");
    s.flag(`crashing-${service}-1.2.0`);
    const { status, out } = s.deploy("1.2.0");
    assert.equal(status, 1, out);
    assert.match(out, /1\.2\.0 is not healthy/);
    assert.match(out, /deploy\.sh 1\.1\.0\n/);
    assert.doesNotMatch(s.file("deploy/.deployed"), /1\.2\.0/);
  });
}

for (const problem of ["broken-api", "crashing-refresh"]) {
  test(`a version left ${problem} is not the way back from the next one`, () => {
    const s = server();
    s.deploy("1.1.0");
    s.flag(`${problem}-1.2.0`);
    assert.equal(s.deploy("1.2.0").status, 1);
    s.flag("broken-web-1.4.0");
    const { status, out } = s.deploy("1.4.0");
    assert.equal(status, 1, out);
    assert.match(out, /deploy\.sh 1\.1\.0\n/);
  });
}

test("a plain docker compose up on the server stays on the deployed version", () => {
  const s = server();
  for (const version of ["1.1.0", "1.2.0", "1.1.0"]) {
    assert.equal(s.deploy(version).status, 0);
    s.onServer("docker compose -p deploy up -d");
    assert.deepEqual(s.running(), imagesOf(version));
  }
});

test("an override file the owner wrote is kept, and the deploy says it did not pin", () => {
  const s = server();
  s.edit("deploy/compose.override.yml", "services: {}\n");
  const { status, out } = s.deploy("1.1.0");
  assert.equal(status, 0, out);
  assert.match(out, /compose\.override\.yml is yours, so 1\.1\.0 is not pinned/);
  assert.equal(s.file("deploy/compose.override.yml"), "services: {}\n");
  assert.equal(s.file("deploy/docker-compose.override.yml"), "");
});

for (const pulled of [false, true]) {
  test(`the printed way back to hand-built images works${pulled ? " when the checkout has moved past them" : ""}`, () => {
    const s = server();
    if (pulled) s.pull("v1.1.0");
    s.flag("broken-api-1.2.0");
    const { status, out } = s.deploy("1.2.0");
    assert.equal(status, 1, out);
    s.onServer(out.match(/^ {2}(ssh .*)$/m)[1]);
    const local = imagesOf("local-deploy");
    assert.deepEqual(s.running(), pulled ? local : ["deploy-api", "deploy-refresh", "deploy-web"]);
    if (pulled) assert.match(s.log("docker.log"), /^tag deploy-api \S+-api:local-deploy$/m);
    s.onServer("docker compose -p deploy up -d");
    assert.deepEqual(s.running(), pulled ? local : ["deploy-api", "deploy-refresh", "deploy-web"]);
  });
}

test("the way back works for a second project and leaves the first one's images alone", () => {
  const s = server({ project: "sf-other" });
  s.pull("v1.1.0");
  s.flag("broken-api-1.2.0");
  const { status, out } = s.deploy("1.2.0");
  assert.equal(status, 1, out);
  s.onServer(out.match(/^ {2}(ssh .*)$/m)[1]);
  assert.deepEqual(s.running(), imagesOf("local-sf-other"));
  assert.doesNotMatch(s.log("images"), /:local(-deploy)?$/m);
});

test("fails when a container answers but is not in state running", () => {
  const s = server();
  s.deploy("1.1.0");
  s.flag("stuck-refresh-1.2.0");
  const { status, out } = s.deploy("1.2.0");
  assert.equal(status, 1, out);
  assert.match(out, /1\.2\.0 is not healthy/);
});

test("a deploy that stopped half way does not become the way back to hand-built images", () => {
  const s = server();
  const byHand = s.head();
  s.flag("fail-up");
  assert.equal(s.deploy("1.1.0").status, 1);
  // The checkout has moved to the tag, but the hand-built images still run.
  assert.equal(s.head(), s.commitOf("v1.1.0"));
  assert.deepEqual(s.running(), ["deploy-api", "deploy-refresh", "deploy-web"]);
  const { status, out } = s.deploy("1.2.0");
  assert.equal(status, 1, out);
  assert.equal(s.file("deploy/.deployed"), `commit:${byHand}\n`);
  assert.match(out, new RegExp(`git checkout --detach ${byHand} `));
});

test("fails when the API cannot read its database", () => {
  const s = server();
  s.flag("broken-catalog");
  assert.equal(s.deploy("1.1.0").status, 1);
});

test("the first versioned deploy can go back to the images that were built by hand", () => {
  const s = server();
  const byHand = s.head();
  s.flag("broken-api-1.1.0");
  for (let run = 0; run < 2; run++) {
    const { status, out } = s.deploy("1.1.0");
    assert.equal(status, 1, out);
    assert.ok(out.replaceAll("\\", "").includes(`git checkout --detach ${byHand} && cd deploy && docker compose`), out);
  }
});

test("a failed schema step leaves the site and the checkout as they were", () => {
  const s = server();
  const [running, head] = [s.running(), s.head()];
  s.flag("fail-migrate");
  const { status, out } = s.deploy("1.1.0");
  assert.equal(status, 1, out);
  assert.match(out, /The running site was not changed/);
  assert.deepEqual([s.running(), s.head()], [running, head]);
});

test("stops before touching anything when the version cannot be deployed", () => {
  const s = server();
  const [running, head] = [s.running(), s.head()];
  const refused = (version, reason) => {
    const { status, out } = s.deploy(version);
    assert.equal(status, 1, out);
    assert.match(out, reason);
    assert.match(out, /The running site was not changed/);
    assert.deepEqual([s.running(), s.head()], [running, head]);
  };
  refused("9.9.9", /there is no tag v9\.9\.9/);
  refused("1.0.0", /older than versioned images/);
  refused("1.3.1", /package\.json at v1\.3\.1 does not say 1\.3\.1/);
  s.flag("refuse-pull");
  s.flag("fail-build");
  refused("1.1.0", /no images for 1\.1\.0/);
  s.unflag("refuse-pull");
  s.edit("package.json", "edited on the server\n");
  refused("1.1.0", /the checkout could not move to v1\.1\.0/);
});

test("says so when the connection drops", () => {
  const s = server();
  s.flag("connection-lost");
  const { status, out } = s.deploy("1.1.0");
  assert.equal(status, 255);
  assert.match(out, /connection to the server failed/);
});

test("refuses anything that is not a release version, without calling ssh", () => {
  const s = server();
  for (const version of ["", "main", "1.1", "1.1.0-dev", "'1.1.0; reboot'"]) {
    assert.equal(s.deploy(version).status, 2, version);
  }
  assert.equal(s.log("ssh.log"), "");
});
