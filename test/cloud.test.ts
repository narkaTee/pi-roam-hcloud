import assert from "node:assert/strict";
import { test } from "node:test";
import {
	Cloud,
	cloudInit,
	FIREWALL_LABEL,
	FIREWALL_VERSION,
	LABEL,
} from "../cloud.ts";

const KEY =
	"ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIBfaQ7eW3ANzfjlqv2IKUKLDI4xJ5V1MTpa68aF5AAPY";

test("cloud-init locks down SSH and requires sshguard to start before reporting readiness", () => {
	const init = cloudInit(KEY);
	assert.match(init, /PermitRootLogin no/);
	assert.match(init, /PasswordAuthentication no/);
	assert.match(init, /KbdInteractiveAuthentication no/);
	assert.match(init, /AuthenticationMethods publickey/);
	assert.match(
		init,
		/systemctl is-active --quiet sshguard; touch \/var\/lib\/pi-roam-ready/,
	);
	assert.match(init, /\/etc\/ssh\/ssh_host_ed25519_key.pub/);
	assert.ok(init.includes(KEY));
	assert.throws(() => cloudInit(`${KEY}\nmalformed`), /Invalid generated/);
});

test("create marks the Debian 13 VM as having the guest firewall", async () => {
	const api = new Cloud("fake-token", async (url, init) => {
		assert.equal(url, "https://api.hetzner.cloud/v1/servers");
		assert.equal(init?.method, "POST");
		assert.equal(init?.redirect, "error");
		const body = JSON.parse(String(init?.body));
		assert.equal(body.image, "debian-13");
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
	assert.equal(
		(
			await api.create(
				"pi-x",
				"ownership",
				{ location: "fsn1", serverType: "cx23" },
				KEY,
			)
		).id,
		13,
	);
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
