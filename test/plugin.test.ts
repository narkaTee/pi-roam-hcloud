import assert from "node:assert/strict";
import { test } from "node:test";
import { until, Workspace, withAbortSignal, withTicks } from "@earendil-works/pi-roam/v1";
import { CatalogQuery } from "../catalog-contract.ts";
import { LABEL } from "../cloud.ts";
import { catalog } from "./catalog-fixture.ts";
import { fakeCloud, INVALID, OTHER, ROTATED, TOKEN } from "./hcloud-fixture.ts";
import { pluginTest } from "./plugin-fixture.ts";

test("making an entry starts provisioning and a lost create response does not cause another POST", async (t) => {
	const app = await pluginTest(t);
	const cloud = fakeCloud(t, ({ method, init }, reply) => {
		if (method !== "POST") return reply();
		const { user_data, labels } = JSON.parse(String(init.body));
		assert.match(user_data, /RuntimeMaxSec=8min/);
		assert.ok(!user_data.includes(TOKEN), "the API token never goes to the guest");
		assert.ok(labels[LABEL]);
		const server = reply();
		assert.ok(server.ok);
		cloud.servers.get(42)!.public_net.ipv4.ip = "";
		throw new Error("Simulated lost create response");
	});
	await app.asOwner(async (ctx) => {
		const settings = await app.settings(ctx);
		await settings.saveToken({ token: TOKEN }, ctx);
		const { thing, vm } = await app.makeVm(ctx);
		await until(vm.vm, (row) => row.phase === "error", ctx);
		assert.equal(await app.nameOf(thing), "Build VM", "an uncertain create leaves a saved entry to retry");
		await vm.provision(ctx);
		assert.equal(vm.vm.value.phase, "error");
		assert.equal(vm.vm.value.serverId, 42, "remember the ID even before the server gets its IP");
		assert.match(vm.vm.value.detail, /public IPv4/);
		cloud.servers.get(42)!.public_net.ipv4.ip = "127.0.0.1";
		await vm.provision(ctx);
		assert.equal(vm.vm.value.phase, "verify");
		assert.equal(vm.vm.value.ip, "127.0.0.1");
		assert.equal(cloud.requests.filter(({ method }) => method === "POST").length, 1);
	});
});

test("token rotation rejects a different project, cancels stale catalog reads, and updates VM cleanup", async (t) => {
	const app = await pluginTest(t);
	let pricingStarted: ((signal: AbortSignal) => void) | undefined;
	let expectedToken = TOKEN;
	fakeCloud(t, ({ token, method, url, init }, reply) => {
		if (token === INVALID) return new Response(null, { status: 401 });
		if (token === OTHER) return Response.json({ servers: [] });
		if (method !== "GET" || url.pathname !== "/v1/servers") assert.equal(token, expectedToken);
		if (url.pathname !== "/v1/pricing" || !pricingStarted) return reply();
		const signal = init.signal;
		assert.ok(signal);
		signal.throwIfAborted();
		pricingStarted(signal);
		return new Promise((_resolve, reject) => {
			signal.addEventListener("abort", () => reject(signal.reason), { once: true });
		});
	});
	await app.asOwner(async (ctx) => {
		const settings = await app.settings(ctx);
		assert.equal(settings.configured.value, false);
		await assert.rejects(settings.saveToken({ token: INVALID }, ctx), /HTTP 401/);
		assert.equal(settings.configured.value, false);
		await settings.saveToken({ token: TOKEN }, ctx);
		await until(settings.configured, (configured) => configured, ctx);
		const query = await ctx.get(CatalogQuery, {});
		assert.deepEqual(await query.load(ctx), catalog);
		const { vm } = await app.makeVm(ctx);
		await until(vm.vm, (row) => row.phase === "verify", ctx);
		await assert.rejects(settings.saveToken({ token: OTHER }, ctx), /replacement token cannot see/);

		const started = Promise.withResolvers<AbortSignal>();
		pricingStarted = started.resolve;
		const cancel = new AbortController();
		const cancelled = assert.rejects(query.load(withAbortSignal(cancel.signal, ctx)));
		const cancelledSignal = await started.promise;
		const httpAborted = new Promise<void>((resolve) =>
			cancelledSignal.addEventListener("abort", () => resolve(), { once: true, signal: t.signal }),
		);
		cancel.abort();
		await Promise.all([cancelled, httpAborted]);

		const oldStarted = Promise.withResolvers<AbortSignal>();
		pricingStarted = oldStarted.resolve;
		const oldRead = assert.rejects(query.load(ctx), /token changed/);
		const oldSignal = await oldStarted.promise;
		await settings.saveToken({ token: ROTATED }, ctx);
		expectedToken = ROTATED;
		await oldRead;
		assert.ok(oldSignal.aborted);
		pricingStarted = undefined;
		assert.deepEqual(await query.load(ctx), catalog);
		await vm.destroy(ctx);
	});
});

test("Destroy retains the entry until Hetzner confirms deletion without blocking catalog reads", async (t) => {
	const app = await pluginTest(t);
	let deletes = 0;
	let checks = 0;
	const checking = Promise.withResolvers<void>();
	const releaseCheck = Promise.withResolvers<void>();
	const cloud = fakeCloud(t, async ({ method, url }, reply) => {
		if (url.pathname !== "/v1/servers/42") return reply();
		if (method === "DELETE") return new Response(null, { status: ++deletes === 1 ? 503 : 204 });
		if (deletes === 2) {
			if (++checks === 1) {
				checking.resolve();
				await releaseCheck.promise;
			} else cloud.servers.delete(42);
		}
		return reply();
	});
	await app.asOwner(async (ctx) => {
		await (await app.settings(ctx)).saveToken({ token: TOKEN }, ctx);
		const { thing, vm } = await app.makeVm(ctx);
		await until(vm.vm, (row) => row.phase === "verify", ctx);
		await assert.rejects(vm.destroy(ctx), /HTTP 503/);
		await until(vm.vm, (row) => row.phase === "destroying" && row.detail.includes("HTTP 503"), ctx);
		assert.equal(await app.nameOf(thing), "Build VM");
		assert.ok(cloud.servers.has(42));

		const removing = vm.destroy(ctx);
		try {
			await Promise.race([checking.promise, removing.then(() => assert.fail("Destroy returned before checking"))]);
			assert.equal(await app.nameOf(thing), "Build VM");
			const query = await ctx.get(CatalogQuery, {});
			assert.deepEqual(await query.load(withAbortSignal(AbortSignal.timeout(2000), ctx)), catalog);
		} finally {
			releaseCheck.resolve();
			await removing;
		}
		assert.equal(checks, 2);
		assert.equal(await app.nameOf(thing), null);
	});
});

test("Destroy removes an entry whose server is already gone without sending DELETE", async (t) => {
	const app = await pluginTest(t);
	const cloud = fakeCloud(t);
	await app.asOwner(async (ctx) => {
		await (await app.settings(ctx)).saveToken({ token: TOKEN }, ctx);
		const { thing, vm } = await app.makeVm(ctx);
		await until(vm.vm, (row) => row.phase === "verify", ctx);
		assert.ok(cloud.servers.delete(42));
		await vm.destroy(ctx);
		assert.equal(await app.nameOf(thing), null);
		assert.equal(
			cloud.requests.some(({ method }) => method === "DELETE"),
			false,
		);
	});
});

test("generic removal tries cloud cleanup once and releases the token rotation guard even on failure", async (t) => {
	const app = await pluginTest(t);
	const failed = Promise.withResolvers<void>();
	const stderr = console.error;
	t.mock.method(console, "error", (...args: unknown[]) => {
		if (String(args[0]).includes("best-effort cleanup failed")) failed.resolve();
		else stderr(...args);
	});
	const cloud = fakeCloud(t, ({ method, token }, reply) => {
		if (method === "DELETE") return new Response(null, { status: 503 });
		if (token === OTHER) return Response.json({ servers: [] });
		return reply();
	});
	await app.asOwner(async (ctx) => {
		const settings = await app.settings(ctx);
		await settings.saveToken({ token: TOKEN }, ctx);
		const { thing, vm } = await app.makeVm(ctx);
		await until(vm.vm, (row) => row.phase === "verify", ctx);
		const move = withTicks(await ctx.get(Workspace, { workspace: app.global }), "move");
		assert.ok(move);
		await move.removeThing({ thing }, ctx);
		assert.equal(await app.nameOf(thing), null);
		await failed.promise;
		await settings.saveToken({ token: OTHER }, ctx);
		assert.ok(cloud.servers.has(42), "local removal does not imply cloud deletion");
		assert.equal(cloud.requests.filter(({ method }) => method === "DELETE").length, 1);
	});
});
