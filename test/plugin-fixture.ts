import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT,
	type Ctx,
	type PiRoamPrincipal,
	until,
	Workspace,
	withAbortSignal,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { FileVaultKind } from "@earendil-works/pi-roam/v1/secrets";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { owner, testServer } from "@earendil-works/pi-roam/v1/testing";
import { Connection, Vm, type VmId } from "../contract.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const plan = { location: "fsn1", serverType: "cx23" };

// Keep the plugin outside the checkout: Pi Roam refuses roots that contain its built-in plugins.
async function copyPlugin(fakeGuest: boolean) {
	const scratch = await mkdtemp(join(tmpdir(), "prhc-test-"));
	const plugin = join(scratch, "plugin");
	try {
		await mkdir(plugin);
		for (const file of await readdir(root)) {
			if (/\.(ts|tsx)$/.test(file) || ["package.json", "plugin.json", "README.md"].includes(file)) {
				await cp(join(root, file), join(plugin, file));
			}
		}
		await symlink(join(root, "node_modules"), join(plugin, "node_modules"));
		if (fakeGuest) {
			await mkdir(join(plugin, "test"));
			await cp(join(root, "test/guest-fixture.ts"), join(plugin, "test/guest-fixture.ts"));
			await rename(join(plugin, "server.ts"), join(plugin, "server-impl.ts"));
			await writeFile(
				join(plugin, "server.ts"),
				`import { createServer } from "./server-impl.ts";
import { createGuest } from "./test/guest-fixture.ts";
export default createServer(createGuest());
`,
			);
		}
		return { plugin, cleanup: () => rm(scratch, { recursive: true, force: true }) };
	} catch (error) {
		await rm(scratch, { recursive: true, force: true });
		throw error;
	}
}

export async function pluginTest(t: TestContext, { fakeGuest = false } = {}) {
	const copy = await copyPlugin(fakeGuest);
	const context = withAbortSignal(t.signal, BACKGROUND_CONTEXT);
	const pi = await testServer({ plugins: [copy.plugin] }, context).catch(async (error) => {
		await copy.cleanup();
		throw error;
	});
	t.after(async () => {
		try {
			await pi.close(BACKGROUND_CONTEXT);
		} finally {
			await copy.cleanup();
		}
	});
	const global = await pi.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	const connection = await pi.host.root(async (ctx) => {
		const vault = await ctx.get(OneThing, { kind: FileVaultKind.name });
		await until(vault.thing, (id) => id !== "", ctx);
		const held = await ctx.get(OneThing, { kind: Connection.name });
		return until(held.thing, (id) => id !== "", ctx);
	}, context);
	const client = await pi.client(await owner(pi, context), context);
	return {
		pi,
		context,
		global,
		connection,
		asOwner: <T>(run: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>) => client.root(run, context),
		settings: async (ctx: Ctx<PiRoamPrincipal>) => {
			const settings = withTicks(
				await ctx.get(Connection.contract, { workspace: global, thing: connection }),
				"credential",
			);
			assert.ok(settings);
			return settings;
		},
		makeVm: async (ctx: Ctx<PiRoamPrincipal>, name = "Build VM") => {
			const make = withTicks(await ctx.get(Workspace, { workspace: global }), "make");
			assert.ok(make);
			const { thing } = await make.makeThing({ kind: Vm.name, name, input: plan }, ctx);
			const vm = withTicks(await ctx.get(Vm.contract, { workspace: global, thing: thing as VmId }), "manage");
			assert.ok(vm);
			return { thing: thing as VmId, vm };
		},
		nameOf: (thing: VmId) => pi.host.root(async (ctx) => (await ctx.get(Things, {})).nameOf({ thing }, ctx), context),
	};
}
