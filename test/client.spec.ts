import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {
    mkdir,
    mkdtemp,
    readFile,
    rm,
    symlink,
    writeFile,
} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {test} from "node:test";
import {promisify} from "node:util";

const run = promisify(execFile);
const cli = path.resolve("dist/cli/cli.js");
const shell = path.resolve("dist/open-api-generation/generate.sh");

test("client generation stages output and preserves existing files on failure", async (t) => {
    const cwd = await mkdtemp(path.join(tmpdir(), "miller client "));
    t.after(() => rm(cwd, {recursive: true, force: true}));
    const env = {...process.env, PATH: cwd + path.delimiter + process.env.PATH};
    const output = path.join(cwd, "client with spaces");
    const args = [
        cli,
        "api:write-client",
        "-o",
        output,
        "--packageName",
        "@example/client",
    ];
    await mkdir(path.join(cwd, "open-api"));
    await writeFile(path.join(cwd, "open-api/swagger.json"), "{}");
    await writeFile(
        path.join(cwd, "npx"),
        `#!/bin/sh
set -e
test -z "$FAIL_GENERATOR"
while test "$1" != "-o"; do shift; done
mkdir -p "$2/src"
echo 'export const value = 1' > "$2/src/index.ts"
`,
        {mode: 0o755}
    );
    await writeFile(
        path.join(cwd, "pnpm"),
        `#!/bin/sh
mkdir -p node_modules/.bin
ln -s "${path.resolve("node_modules/.bin/tsc")}" node_modules/.bin/tsc
`,
        {mode: 0o755}
    );
    await assert.rejects(run("sh", [shell], {cwd, env}));
    await assert.rejects(
        run(process.execPath, [...args.slice(0, 3), cwd, ...args.slice(4)], {
            cwd,
            env,
        })
    );
    await mkdir(output);
    const unrelated = path.join(output, "unrelated");
    await writeFile(unrelated, "keep");
    await assert.rejects(run(process.execPath, args, {cwd, env}));
    assert.equal(await readFile(unrelated, "utf8"), "keep");
    await rm(unrelated);
    await run(process.execPath, args, {cwd, env});
    const compiled = path.join(output, "dist/index.js");
    const first = await readFile(compiled, "utf8");
    await assert.rejects(
        run(process.execPath, args, {cwd, env: {...env, FAIL_GENERATOR: "yes"}})
    );
    assert.equal(await readFile(compiled, "utf8"), first);
    const link = path.join(cwd, "link");
    await symlink(output, link);
    await assert.rejects(
        run(process.execPath, [...args.slice(0, 3), link, ...args.slice(4)], {
            cwd,
            env,
        })
    );
    const bin = path.join(cwd, "generate-client");
    await symlink(shell, bin);
    await run("sh", [bin, output, "", "", "@example/client"], {cwd, env});
    assert.equal(await readFile(compiled, "utf8"), first);
});
