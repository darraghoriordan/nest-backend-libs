import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {access} from "node:fs/promises";
import {test} from "node:test";
import {DataSource} from "typeorm";
import manifest from "../package.json" with {type: "json"};

for (const [path, entry] of Object.entries(manifest.exports)) {
    test(`load public entry point ${path}`, async () => {
        await access(entry.types);
        await import(manifest.name + path.slice(1));
    });
}

test("the built CLI can start", () => {
    const help = execFileSync(manifest.bin.miller, ["--help"], {
        encoding: "utf8",
    });
    assert.match(help, /api:write-client/);
});

test("PostgreSQL can map all exported entities", async () => {
    const {NEST_BACKEND_LIB_ENTITIES} =
        await import("@darraghor/nest-backend-libs/database");
    // Exercise the compiled decorator metadata without opening a connection.
    class MetadataSource extends DataSource {
        async validate() {
            await this.buildMetadatas();
            for (const entity of NEST_BACKEND_LIB_ENTITIES) {
                assert.ok(this.hasMetadata(entity), entity.name);
            }
        }
    }
    await new MetadataSource({
        type: "postgres",
        entities: [...NEST_BACKEND_LIB_ENTITIES],
    }).validate();
});

for (const name of ["PostgresDatabaseModule", "SqliteDatabaseModule"]) {
    test(
        name + " registers a connection only on explicit initialization",
        () => {
            const script = `import {${name}} from "@darraghor/nest-backend-libs/database";
            const registration = ${name}.forRoot();
            if (registration.imports.length !== 1) process.exit(1);`;
            const result = execFileSync(
                process.execPath,
                ["--input-type=module", "-e", script],
                {encoding: "utf8"}
            );
            assert.doesNotMatch(result, /already registered/);
        }
    );
}
