import assert from "node:assert/strict";
import { test } from "node:test";
import { until, Workspace, withTicks } from "@earendil-works/pi-roam/v1";
import { ids, person } from "@earendil-works/pi-roam/v1/testing";
import { CatalogQuery } from "../catalog-contract.ts";
import { Connection, Vm } from "../contract.ts";
import { Targets } from "../targets-contract.ts";
import { fakeCloud, TOKEN } from "./hcloud-fixture.ts";
import { pluginTest } from "./plugin-fixture.ts";

test("a workspace admin who is not the Pi owner cannot load prices, save a token, or provision", async (t) => {
	const app = await pluginTest(t);
	const cloud = fakeCloud(t);
	const { thing } = await app.asOwner(async (ctx) => {
		await (await app.settings(ctx)).saveToken({ token: TOKEN }, ctx);
		const result = await app.makeVm(ctx);
		await until(result.vm.vm, (row) => row.phase === "verify", ctx);
		return result;
	});
	const admin = await person(app.pi, { name: "Workspace admin", in: [app.global], role: "admin" }, app.context);
	const client = await app.pi.client(admin, app.context);
	const initialCalls = cloud.requests.length;
	await client.root(async (ctx) => {
		await assert.rejects(async () => (await ctx.get(CatalogQuery, {})).load(ctx), /owner/i);
		const connection = withTicks(
			await ctx.get(Connection.contract, { workspace: app.global, thing: app.connection }),
			"credential",
		);
		assert.ok(connection, "the workspace role grants the method tick, but only the owner can use it");
		await assert.rejects(connection.saveToken({ token: TOKEN }, ctx), /only the Pi owner/i);
		const vm = withTicks(await ctx.get(Vm.contract, { workspace: app.global, thing }), "manage");
		assert.ok(vm);
		await assert.rejects(vm.provision(ctx), /only the Pi owner/i);
		const make = withTicks(await ctx.get(Workspace, { workspace: app.global }), "make");
		assert.ok(make);
		await assert.rejects(
			make.makeThing(
				{ kind: Vm.name, name: "Unauthorized VM", input: { location: "fsn1", serverType: "cx23" } },
				ctx,
			),
			/only the Pi owner/i,
		);
	}, app.context);
	assert.equal(cloud.requests.length, initialCalls);
});

test("a worker without workspace access cannot obtain a VM target", async (t) => {
	const app = await pluginTest(t);
	fakeCloud(t);
	const { thing } = await app.asOwner(async (ctx) => {
		await (await app.settings(ctx)).saveToken({ token: TOKEN }, ctx);
		return app.makeVm(ctx);
	});
	const worker = await app.pi.client({ kind: "worker", session: ids.session("not-in-workspace") }, app.context);
	await worker.root(async (ctx) => {
		await assert.rejects(
			async () => (await ctx.get(Targets, { workspace: app.global, machine: thing })).target(ctx),
			/not (an agent )?working/i,
		);
	}, app.context);
});
