import {execFile} from "node:child_process";
import {
    access,
    copyFile,
    lstat,
    mkdir,
    mkdtemp,
    readFile,
    readdir,
    realpath,
    rename,
    rm,
    writeFile,
} from "node:fs/promises";
import path from "node:path";
import {promisify} from "node:util";

const run = promisify(execFile);
const marker = ".miller-generated";
const templates = new URL(
    "../open-api-generation/api-client-templates/",
    import.meta.url
);

export async function generateClient(
    output: string,
    name: string,
    schema = "open-api/swagger.json"
) {
    if (
        !output.trim() ||
        !name ||
        !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name)
    ) {
        throw new Error(
            "A dedicated output path and valid npm package name are required"
        );
    }
    await access(schema);
    const absolute = path.resolve(output);
    await mkdir(path.dirname(absolute), {recursive: true});
    const parent = await realpath(path.dirname(absolute));
    const target = path.join(parent, path.basename(absolute));
    if (
        target === path.parse(target).root ||
        (process.cwd() + path.sep).startsWith(target + path.sep)
    ) {
        throw new Error(
            "Cannot replace the working directory or its ancestors"
        );
    }
    const existing = await lstat(target).catch((error: unknown) => {
        if (
            !(error instanceof Error) ||
            !("code" in error) ||
            error.code !== "ENOENT"
        )
            throw error;
        return undefined;
    });
    if (existing) {
        if (!existing.isDirectory())
            throw new Error("Expected a dedicated directory");
        if (
            (await readdir(target)).length &&
            (await readFile(path.join(target, marker), "utf8").catch(
                () => ""
            )) !== name
        ) {
            throw new Error(
                "Refusing to overwrite an unmanaged client directory"
            );
        }
    }
    const work = await mkdtemp(path.join(parent, ".miller-"));
    const staged = path.join(work, "client");
    const backup = path.join(work, "previous");
    let restore = false;
    try {
        await run("npx", [
            "@openapitools/openapi-generator-cli",
            "generate",
            "-i",
            path.resolve(schema),
            "-g",
            "typescript-fetch",
            "-o",
            staged,
            "--additional-properties",
            "withInterfaces=true,npmName=" +
                name +
                ",supportsES6=true,modelPropertyNaming=original,enumPropertyNaming=original",
        ]);
        const template = await readFile(
            new URL("package-json-template.json", templates),
            "utf8"
        );
        const manifest = JSON.parse(template) as {name: string};
        manifest.name = name;
        await writeFile(
            path.join(staged, "package.json"),
            JSON.stringify(manifest, null, 4)
        );
        await copyFile(
            new URL("api-client-ts-config-template.json", templates),
            path.join(staged, "tsconfig.json")
        );
        await run(
            "pnpm",
            [
                "install",
                "--ignore-workspace",
                "--ignore-scripts",
                "--no-frozen-lockfile",
            ],
            {cwd: staged}
        );
        await run(path.join(staged, "node_modules/.bin/tsc"), [], {
            cwd: staged,
        });
        await access(path.join(staged, "dist/index.js"));
        await writeFile(path.join(staged, marker), name);
        if (existing) {
            const current = await lstat(target);
            if (
                current.ino !== existing.ino ||
                current.mtimeMs !== existing.mtimeMs
            )
                throw new Error("Output changed during generation");
            await rename(target, backup);
            restore = true;
        }
        await rename(staged, target);
        restore = false;
    } finally {
        // A failed restore leaves the backup in place for manual recovery.
        if (restore) await rename(backup, target);
        await rm(work, {recursive: true, force: true});
    }
}
