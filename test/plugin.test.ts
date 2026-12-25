import assert from "node:assert/strict";
import { cp, mkdtemp, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	until,
	Workspace,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { owner, testServer } from "@earendil-works/pi-roam/v1/testing";
import { FileVaultKind } from "@earendil-works/pi-roam/v1/secrets";
import { Connection, Vm, type VmId } from "../contract.ts";
import { LABEL } from "../cloud.ts";

import { CatalogQuery } from "../catalog-contract.ts";
import { catalog, catalogResponse } from "./catalog-fixture.ts";

test("real Pi plugin makes a machine, reconciles a timed-out create, retains a failed delete, and removes the entry after confirmation", async (t) => {
	const scratch = await mkdtemp(join(tmpdir(), "prhc-test-"));
	const root = fileURLToPath(new URL("../", import.meta.url));
	const plugin = join(scratch, "plugin");
	const firstToken = "fake_first_hetzner_project_token";
	const rotatedToken = "fake_rotated_hetzner_project_token";
	const otherToken = "fake_other_hetzner_project_token";
	const invalidToken = "fake_invalid_hetzner_project_token";
	t.after(() => rm(scratch, { recursive: true, force: true }));
	for (const file of await readdir(root)) {
		if (
			file.endsWith(".ts") ||
			file.endsWith(".tsx") ||
			file === "package.json" ||
			file === "plugin.json" ||
			file === "README.md"
		) {
			await cp(join(root, file), join(plugin, file));
		}
	}
	await symlink(join(root, "node_modules"), join(plugin, "node_modules"));
	const pi = await testServer({ plugins: [plugin] }, context);
	try {
		const connectionThing = await pi.host.root(async (ctx) => {
			const vault = await ctx.get(OneThing, { kind: FileVaultKind.name });
			await until(vault.thing, (id) => id !== "", ctx);
			const connection = await ctx.get(OneThing, { kind: Connection.name });
			return until(connection.thing, (id) => id !== "", ctx);
		}, context);
		const person = await owner(pi, context);
		const global = await pi.host.root(
			async (ctx) => (await ctx.get(Things, {})).pi({}, ctx),
			context,
		);
		const client = await pi.client(person, context);
		let calls = 0;
		let posts = 0;
		let deletes = 0;
		let checksAfterDelete = 0;
		let server:
			| {
					id: number;
					name: string;
					labels: Record<string, string>;
					public_net: { ipv4: { ip: string } };
			  }
			| undefined;
		const nativeFetch = fetch;
		t.mock.method(
			globalThis,
			"fetch",
			async (request: RequestInfo | URL, init?: RequestInit) => {
				const url = new URL(String(request));
				if (url.hostname !== "api.hetzner.cloud")
					return nativeFetch(request, init);
				const auth = new Headers(init?.headers).get("Authorization");
				calls++;
				if (auth === `Bearer ${invalidToken}`)
					return new Response(null, { status: 401 });
				if (auth === `Bearer ${otherToken}`)
					return Response.json({ servers: [] });
				if (init?.method === "POST") {
					assert.equal(auth, `Bearer ${firstToken}`);
					posts++;
					const { name, labels, user_data } = JSON.parse(String(init.body));
					assert.match(user_data, /RuntimeMaxSec=8min/);
					assert.ok(
						!user_data.includes(firstToken),
						"the Hetzner API token never goes to the guest",
					);
					assert.ok(labels[LABEL]);
					server = {
						id: 42,
						name,
						labels,
						public_net: { ipv4: { ip: "127.0.0.1" } },
					};
					throw new Error("Simulated lost create response");
				}
				if (init?.method === "DELETE") {
					assert.equal(
						auth,
						`Bearer ${rotatedToken}`,
						"existing VM cleanup uses the rotated vault token",
					);
					assert.equal(url.pathname, "/v1/servers/42");
					deletes++;
					if (deletes === 1) return new Response(null, { status: 503 });
					return new Response(null, { status: 204 });
				}
				if (
					url.pathname === "/v1/servers/42" &&
					deletes === 2 &&
					++checksAfterDelete === 2
				)
					server = undefined;
				const catalogData = catalogResponse(url);
				if (catalogData) {
					assert.equal(auth, `Bearer ${firstToken}`);
					return catalogData;
				}
				return url.pathname === "/v1/servers"
					? Response.json({
							servers: server
								? [{ ...server, public_net: { ipv4: { ip: "" } } }]
								: [],
						})
					: server
						? Response.json({ server })
						: new Response(null, { status: 404 });
			},
		);
		await client.root(async (ctx) => {
			const make = withTicks(
				await ctx.get(Workspace, { workspace: global }),
				"make",
			)!;

			const settings = withTicks(
				await ctx.get(Connection.contract, {
					workspace: global,
					thing: connectionThing,
				}),
				"credential",
			)!;
			assert.equal(settings.configured.value, false);
			await assert.rejects(
				settings.saveToken({ token: invalidToken }, ctx),
				/HTTP 401/,
			);
			assert.equal(settings.configured.value, false);
			await settings.saveToken({ token: firstToken }, ctx);
			await until(settings.configured, (configured) => configured, ctx);
			const query = await ctx.get(CatalogQuery, {});
			assert.deepEqual(await query.load(ctx), catalog);
			const initialCalls = calls;
			const { thing } = await make.makeThing(
				{
					kind: Vm.name,
					name: "Build VM",
					input: { location: "fsn1", serverType: "cx23" },
				},
				ctx,
			);
			assert.equal(calls, initialCalls, "making the machine is non-billable");
			const vm = withTicks(
				await ctx.get(Vm.contract, { workspace: global, thing: thing as VmId }),
				"manage",
			)!;
			assert.equal(vm.vm.value.phase, "new");
			await vm.provision(ctx);
			assert.equal(vm.vm.value.phase, "error");
			await vm.provision(ctx);
			assert.equal(vm.vm.value.phase, "error");
			assert.equal(
				vm.vm.value.serverId,
				42,
				"remember a server even if it has no IP yet",
			);
			assert.match(vm.vm.value.detail, /public IPv4/);
			await vm.provision(ctx);
			assert.equal(vm.vm.value.phase, "verify");
			assert.equal(vm.vm.value.ip, "127.0.0.1");
			assert.equal(posts, 1);
			await assert.rejects(
				settings.saveToken({ token: otherToken }, ctx),
				/replacement token cannot see/,
			);
			await settings.saveToken({ token: rotatedToken }, ctx);
			const nameOf = () =>
				pi.host.root(
					async (root) => (await root.get(Things, {})).nameOf({ thing }, root),
					context,
				);
			await assert.rejects(vm.destroy(ctx), /HTTP 503/);
			await until(
				vm.vm,
				(entry) =>
					entry.phase === "destroying" && entry.detail.includes("HTTP 503"),
				ctx,
			);
			assert.equal(await nameOf(), "Build VM");
			assert.equal(server?.id, 42);
			const removing = vm.destroy(ctx);
			await eventually(() => checksAfterDelete === 1);
			assert.equal(
				await nameOf(),
				"Build VM",
				"DELETE acknowledgement alone is not confirmation",
			);
			await removing;
			assert.equal(checksAfterDelete, 2);
			assert.equal(server, undefined);
			assert.equal(await nameOf(), null);
		}, context);
	} catch (error) {
		if (pi.errors.length) console.error(pi.errors);
		throw error;
	} finally {
		await pi.close(context);
	}
});

async function eventually(ready: () => boolean) {
	for (let i = 0; i < 200; i++) {
		if (ready()) return;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	assert.fail("Timed out waiting for the first deletion check");
}
