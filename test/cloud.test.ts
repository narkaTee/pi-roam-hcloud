import assert from "node:assert/strict";
import { test } from "node:test";
import { Cloud, cloudInit, FIREWALL_LABEL, FIREWALL_VERSION, LABEL } from "../cloud.ts";

import { catalog, catalogResponse, types } from "./catalog-fixture.ts";

const KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIBfaQ7eW3ANzfjlqv2IKUKLDI4xJ5V1MTpa68aF5AAPY";

test("cloud-init locks down SSH and requires sshguard to start before reporting readiness", () => {
	const init = cloudInit(KEY);
	assert.match(init, /PermitRootLogin no/);
	assert.match(init, /PasswordAuthentication no/);
	assert.match(init, /KbdInteractiveAuthentication no/);
	assert.match(init, /AuthenticationMethods publickey/);
	assert.match(init, /systemctl is-active --quiet sshguard; touch \/var\/lib\/pi-roam-ready/);
	assert.match(init, /\/etc\/ssh\/ssh_host_ed25519_key.pub/);
	assert.ok(init.includes(KEY));
	assert.throws(() => cloudInit(`${KEY}\nmalformed`), /Invalid generated/);
});

test("create uses the selected OS image and defaults older plans to Debian 13", async () => {
	const images: string[] = [];
	const api = new Cloud("fake-token", async (url, init) => {
		assert.equal(url, "https://api.hetzner.cloud/v1/servers");
		assert.equal(init?.method, "POST");
		assert.equal(init?.redirect, "error");
		const body = JSON.parse(String(init?.body));
		images.push(body.image);
		assert.equal(body.location, "fsn1");
		assert.deepEqual(body.labels, {
			[LABEL]: "ownership",
			[FIREWALL_LABEL]: FIREWALL_VERSION,
		});
		assert.deepEqual(body.public_net, {
			enable_ipv4: true,
			enable_ipv6: false,
		});
		assert.equal(body.firewalls, undefined);
		assert.ok(!body.user_data.includes("fake-token"));
		return Response.json({ server: { id: 13 } });
	});
	const plan = { location: "fsn1", serverType: "cx23" };
	assert.equal((await api.create("pi-x", "ownership", plan, KEY)).id, 13);
	assert.equal((await api.create("pi-x", "ownership", { ...plan, image: "ubuntu-24.04" }, KEY)).id, 13);
	assert.deepEqual(images, ["debian-13", "ubuntu-24.04"]);
});

test("lookup and delete refuse a server without the VM's ownership label", async () => {
	const other = {
		id: 13,
		name: "pi-x",
		status: "running",
		labels: { [LABEL]: "not-ours" },
		public_net: { ipv4: { ip: "192.0.2.1" } },
	};
	const api = new Cloud("fake-token", async (_url, init) => {
		assert.equal(init?.method, "GET");
		return Response.json({ servers: [other] });
	});
	await assert.rejects(api.find("pi-x", "ours"), /does not own/);
	await assert.rejects(api.delete(other, "ours"), /Refusing to delete/);
});

test("catalog paginates and joins project prices, available plans, IPv4 and supported OS images", async () => {
	const api = new Cloud("fake-token", async (input, init) => {
		assert.equal(init?.method, "GET");
		const url = new URL(String(input));
		if (url.pathname === "/v1/server_types") {
			assert.equal(url.searchParams.get("per_page"), "50");
			if (url.searchParams.get("page") === "1") {
				return Response.json({
					server_types: types.slice(0, 2),
					meta: { pagination: { next_page: 2 } },
				});
			}
			assert.equal(url.searchParams.get("page"), "2");
			return Response.json({
				server_types: [
					types[2],
					{
						...types[0],
						id: 4,
						name: "unknown-architecture",
						architecture: "unknown",
					},
					{ ...types[0], id: 5, name: "unpriced" },
				],
			});
		}
		if (url.pathname === "/v1/images") assert.equal(url.searchParams.get("type"), "system");
		const response = catalogResponse(url);
		assert.ok(response, `unexpected ${url.pathname}`);
		return response;
	});
	const result = await api.catalog();
	assert.deepEqual(result, catalog);
	assert.equal(result.currency, "EUR");
	assert.deepEqual(result.offers.find((offer) => offer.serverType === "cx23")?.images, ["debian-13", "ubuntu-24.04"]);
	assert.deepEqual(result.offers.find((offer) => offer.serverType === "cax11")?.images, ["debian-13"]);
	assert.ok(!result.offers.some((offer) => offer.architecture === "unknown"));
	assert.deepEqual(result.offers[0]?.total, {
		hourly: "0.0074",
		monthly: "4.59",
	});
	assert.deepEqual(
		result.offers
			.filter((offer) => offer.serverType === "cax11")
			.map(({ architecture, available, location }) => ({ architecture, available, location })),
		[
			{ architecture: "arm", available: true, location: "fsn1" },
			{ architecture: "arm", available: false, location: "hel1" },
		],
	);
});

test("only a Hetzner 404 confirms that a known server is gone", async () => {
	const malformed = new Cloud("fake-token", async () => Response.json({}));
	await assert.rejects(malformed.waitGone(42), /Deletion is not confirmed/);
	const missing = new Cloud("fake-token", async () => new Response(null, { status: 404 }));
	await missing.waitGone(42);
});

test("catalog cancels remaining endpoint requests if one fails", async () => {
	const signals: AbortSignal[] = [];
	const api = new Cloud("fake-token", async (url, init) => {
		const signal = init?.signal;
		assert.ok(signal);
		signals.push(signal);
		if (String(url).endsWith("/pricing")) return new Response(null, { status: 503 });
		return new Promise((_resolve, reject) => {
			signal.addEventListener("abort", () => reject(signal.reason), {
				once: true,
			});
		});
	});
	await assert.rejects(api.catalog(), /HTTP 503/);
	assert.equal(signals.length, 4);
	assert.ok(signals.every((signal) => signal.aborted));
});
