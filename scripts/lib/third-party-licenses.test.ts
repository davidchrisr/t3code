// oxlint-disable effecttsgo/node-builtin-import -- Tests exercise the Node filesystem build boundary.

import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { generateThirdPartyLicenseManifest } from "./third-party-licenses.js";

const tempDirectories: string[] = [];

async function writeJson(path: string, value: unknown): Promise<void> {
  await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true });
  await NodeFSP.writeFile(path, `${JSON.stringify(value)}\n`, "utf8");
}

async function createFixture(): Promise<{
  readonly appManifest: string;
  readonly configFile: string;
  readonly dependencyRoot: string;
  readonly root: string;
}> {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3code-licenses-"));
  tempDirectories.push(root);
  const appManifest = NodePath.join(root, "package.json");
  const dependencyRoot = NodePath.join(root, "node_modules", "demo-dependency");
  const configFile = NodePath.join(root, "third-party-licenses.config.json");

  await writeJson(appManifest, {
    name: "fixture-app",
    dependencies: { "demo-dependency": "1.2.3" },
  });
  await writeJson(NodePath.join(dependencyRoot, "package.json"), {
    name: "demo-dependency",
    version: "1.2.3",
    license: "MIT",
    main: "index.js",
    repository: "example/demo-dependency",
  });
  await NodeFSP.writeFile(NodePath.join(dependencyRoot, "index.js"), "export {};\n", "utf8");
  await NodeFSP.writeFile(
    NodePath.join(dependencyRoot, "LICENSE"),
    "Demo MIT license text\n",
    "utf8",
  );
  await NodeFSP.writeFile(NodePath.join(root, "asset-notice.txt"), "Asset notice text\n", "utf8");
  await writeJson(configFile, {
    customNotices: [
      {
        name: "demo-asset",
        license: "CC-BY-4.0",
        noticeFile: "asset-notice.txt",
        bundles: ["assets", "web"],
      },
    ],
    packageOverrides: [],
  });
  return { appManifest, configFile, dependencyRoot, root };
}

afterEach(async () => {
  await Promise.all(
    tempDirectories
      .splice(0)
      .map((directory) => NodeFSP.rm(directory, { force: true, recursive: true })),
  );
});

describe("third-party license generation", () => {
  it("collects production packages and custom asset notices", async () => {
    const fixture = await createFixture();
    const workspace = NodePath.join(fixture.root, "node_modules", "@t3tools", "fixture");
    await writeJson(fixture.appManifest, {
      name: "fixture-app",
      dependencies: { "@t3tools/fixture": "workspace:*" },
    });
    await writeJson(NodePath.join(workspace, "package.json"), {
      name: "@t3tools/fixture",
      main: "index.js",
      dependencies: { "demo-dependency": "1.2.3" },
    });
    await NodeFSP.writeFile(NodePath.join(workspace, "index.js"), "export {};\n", "utf8");
    const bundledModuleIds: string[] = [];
    for (const name of ["jsx-runtime", "preact-hooks"]) {
      const nestedRoot = NodePath.join(fixture.dependencyRoot, name);
      await writeJson(NodePath.join(nestedRoot, "package.json"), { name, main: "index.js" });
      const modulePath = NodePath.join(nestedRoot, "index.js");
      await NodeFSP.writeFile(modulePath, "export {};\n", "utf8");
      bundledModuleIds.push(modulePath);
    }
    const manifest = await generateThirdPartyLicenseManifest({
      configFile: fixture.configFile,
      packageManifests: [{ bundle: "web", path: fixture.appManifest }],
      bundledModuleIds,
      bundleName: "web",
    });

    expect(manifest).toEqual({
      schemaVersion: 1,
      entries: [
        {
          bundles: ["assets", "web"],
          kind: "custom",
          license: "CC-BY-4.0",
          name: "demo-asset",
          noticeText: "Asset notice text",
          sourceUrl: null,
          version: null,
        },
        {
          bundles: ["web"],
          kind: "package",
          license: "MIT",
          name: "demo-dependency",
          noticeText: "Demo MIT license text",
          sourceUrl: "https://github.com/example/demo-dependency",
          version: "1.2.3",
        },
      ],
    });
  });

  it("renders generated notices from the committed SPDX templates", async () => {
    const fixture = await createFixture();
    await writeJson(NodePath.join(fixture.root, "third-party-licenses/spdx/v3.28.0/MIT.json"), {
      licenseId: "MIT",
      licenseText: "MIT License\n\nCopyright (c) <year> <copyright holders>\n\nPermission text",
    });
    await writeJson(fixture.configFile, {
      customNotices: [
        {
          name: "generated-asset",
          license: "MIT",
          generatedNotices: [
            {
              licenseId: "MIT",
              copyrights: ["Copyright (c) 2026 Example Author"],
              preamble: ["Adapted for T3 Code."],
            },
          ],
          bundles: ["assets", "web"],
        },
      ],
      packageOverrides: [],
    });

    const manifest = await generateThirdPartyLicenseManifest({
      configFile: fixture.configFile,
      packageManifests: [{ bundle: "web", path: fixture.appManifest }],
    });

    expect(manifest.entries.find((entry) => entry.name === "generated-asset")?.noticeText).toBe(
      "Adapted for T3 Code.\n\nMIT License\n\nCopyright (c) 2026 Example Author\n\nPermission text",
    );
  });

  it.each([
    {
      label: "hidden manifest and entry point",
      name: "demo-dependency",
      specifier: "1.2.3",
      exports: {},
    },
    {
      label: "declared alias with an exported manifest",
      name: "@example/forked-dependency",
      specifier: "npm:@example/forked-dependency@1.2.3",
      exports: { ".": "./index.js", "./package.json": "./package.json" },
    },
    {
      label: "overridden alias with a hidden manifest",
      name: "@example/forked-dependency",
      specifier: "1.2.3",
      exports: { ".": "./index.js" },
    },
    {
      label: "overridden alias with a hidden manifest and entry point",
      name: "@example/forked-dependency",
      specifier: "1.2.3",
      exports: {},
    },
    {
      label: "alias with a versioned nested entry manifest",
      name: "@example/forked-dependency",
      specifier: "npm:@example/forked-dependency@1.2.3",
      exports: { ".": "./nested/index.js" },
      nestedVersion: "9.0.0",
    },
    {
      label: "versionless alias target below a versioned application",
      name: "@example/workspace-dependency",
      specifier: "workspace:@example/workspace-dependency@*",
      exports: { ".": "./index.js" },
      version: undefined,
    },
  ])("finds production package notices for $label", async (input) => {
    const { name, specifier, exports } = input;
    const version = "version" in input ? input.version : "1.2.3";
    const fixture = await createFixture();
    await writeJson(fixture.appManifest, {
      name: "fixture-app",
      version: "4.5.6",
      dependencies: { "demo-dependency": specifier },
    });
    await writeJson(NodePath.join(fixture.dependencyRoot, "package.json"), {
      name,
      version,
      license: "MIT",
      exports,
      repository: "example/demo-dependency",
    });
    if ("nestedVersion" in input) {
      const nestedRoot = NodePath.join(fixture.dependencyRoot, "nested");
      await writeJson(NodePath.join(nestedRoot, "package.json"), {
        name: "nested-entry",
        version: input.nestedVersion,
        license: "Apache-2.0",
      });
      await NodeFSP.writeFile(NodePath.join(nestedRoot, "index.js"), "export {};\n", "utf8");
    }
    if (version === undefined) {
      const workspaceRoot = NodePath.join(fixture.root, "workspace-package");
      await NodeFSP.rename(fixture.dependencyRoot, workspaceRoot);
      await NodeFSP.symlink(workspaceRoot, fixture.dependencyRoot, "junction");
    }

    const manifest = await generateThirdPartyLicenseManifest({
      configFile: fixture.configFile,
      packageManifests: [{ bundle: "web", path: fixture.appManifest }],
      ...("nestedVersion" in input
        ? {
            bundledModuleIds: [NodePath.join(fixture.dependencyRoot, "nested", "index.js")],
            bundleName: "web",
          }
        : {}),
    });

    expect(manifest.entries.filter((entry) => entry.kind === "package")).toEqual([
      {
        bundles: ["web"],
        kind: "package",
        license: "MIT",
        name,
        noticeText: "Demo MIT license text",
        sourceUrl: "https://github.com/example/demo-dependency",
        version: version ?? "unknown",
      },
    ]);
  });

  it("leaves type-only packages out of the notices but still walks their dependencies", async () => {
    const fixture = await createFixture();
    const modules = NodePath.join(fixture.root, "node_modules");
    const write = async (name: string, packageJson: Record<string, unknown>) => {
      await writeJson(NodePath.join(modules, name, "package.json"), {
        name,
        version: "1.0.0",
        license: "MIT",
        ...packageJson,
      });
      await NodeFSP.writeFile(NodePath.join(modules, name, "LICENSE"), `${name} license\n`, "utf8");
    };
    await writeJson(fixture.appManifest, {
      name: "fixture-app",
      dependencies: { "demo-dependency": "1.2.3", "@types/demo": "1.0.0" },
    });
    await write("@types/demo", {
      main: "",
      types: "index.d.ts",
      exports: {
        ".": { types: { import: "./index.d.mts", default: "./index.d.ts" } },
        "./package.json": "./package.json",
      },
      dependencies: { "demo-css-types": "1.0.0", "demo-runtime": "1.0.0" },
    });
    await write("demo-css-types", { main: "", types: "index.d.ts" });
    await write("demo-runtime", { main: "index.js" });

    const manifest = await generateThirdPartyLicenseManifest({
      configFile: fixture.configFile,
      packageManifests: [{ bundle: "web", path: fixture.appManifest }],
    });

    const names = manifest.entries.map((entry) => entry.name);
    expect(names).toContain("demo-dependency");
    expect(names).toContain("demo-runtime");
    expect(names).not.toContain("@types/demo");
    expect(names).not.toContain("demo-css-types");
  });

  it.each([
    {
      shape: "a JS entry next to its declarations",
      entry: {
        main: "./dist/index.mjs",
        exports: { ".": { types: "./dist/index.d.mts", import: "./dist/index.mjs" } },
      },
      indexFile: null,
    },
    { shape: "only a stylesheet", entry: { main: "", style: "dist/theme.css" }, indexFile: null },
    {
      shape: "only a react-native entry",
      entry: { main: "", "react-native": "lib/index.native.js" },
      indexFile: null,
    },
    { shape: "an index.js behind an empty main", entry: { main: "" }, indexFile: "index.js" },
    { shape: "an index.node addon and no main", entry: {}, indexFile: "index.node" },
  ])("keeps a package that declares types but ships $shape", async ({ entry, indexFile }) => {
    const fixture = await createFixture();
    await writeJson(NodePath.join(fixture.dependencyRoot, "package.json"), {
      name: "demo-dependency",
      version: "1.2.3",
      license: "MIT",
      types: "./dist/index.d.mts",
      ...entry,
      repository: "example/demo-dependency",
    });
    if (indexFile !== "index.js") {
      await NodeFSP.rm(NodePath.join(fixture.dependencyRoot, "index.js"));
    }
    if (indexFile !== null) {
      await NodeFSP.writeFile(NodePath.join(fixture.dependencyRoot, indexFile), "", "utf8");
    }

    const manifest = await generateThirdPartyLicenseManifest({
      configFile: fixture.configFile,
      packageManifests: [{ bundle: "web", path: fixture.appManifest }],
    });

    expect(manifest.entries.some((entry) => entry.name === "demo-dependency")).toBe(true);
  });

  it("lists every package behind sibling symlinked bundled modules", async () => {
    const { dependencyRoot, root } = await createFixture();
    const otherRoot = NodePath.join(root, "node_modules", "other-dependency");
    await writeJson(NodePath.join(otherRoot, "package.json"), {
      name: "other-dependency",
      version: "2.0.0",
      license: "MIT",
    });
    await NodeFSP.writeFile(NodePath.join(otherRoot, "LICENSE"), "Other license\n", "utf8");
    await NodeFSP.writeFile(NodePath.join(otherRoot, "index.js"), "export {};\n", "utf8");
    const links = NodePath.join(root, "node_modules", ".links");
    await NodeFSP.mkdir(links);
    await NodeFSP.symlink(NodePath.join(dependencyRoot, "index.js"), NodePath.join(links, "a.js"));
    await NodeFSP.symlink(NodePath.join(otherRoot, "index.js"), NodePath.join(links, "b.js"));

    const manifest = await generateThirdPartyLicenseManifest({
      packageManifests: [],
      bundleName: "web",
      bundledModuleIds: [NodePath.join(links, "a.js"), NodePath.join(links, "b.js")],
    });

    expect(manifest.entries.map((entry) => entry.name)).toEqual([
      "demo-dependency",
      "other-dependency",
    ]);
  });

  it("fails when a production package has no distributable notice text", async () => {
    const fixture = await createFixture();
    await NodeFSP.rm(NodePath.join(fixture.dependencyRoot, "LICENSE"));

    await expect(
      generateThirdPartyLicenseManifest({
        configFile: fixture.configFile,
        packageManifests: [{ bundle: "web", path: fixture.appManifest }],
      }),
    ).rejects.toThrow("does not include a license or notice file");
  });
});
