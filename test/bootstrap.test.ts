import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	BOOTSTRAP_PORT,
	guestProgram,
	guestUnit,
	parseProof,
	stopProof,
} from "../bootstrap.ts";
import { cloudInit } from "../cloud.ts";
import { firewallRules, firewallUnit } from "../firewall.ts";

const HOST_KEY =
	"ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIBfaQ7eW3ANzfjlqv2IKUKLDI4xJ5V1MTpa68aF5AAPY";
const CHALLENGE = "12".repeat(32);
const SECRET = Buffer.from(randomBytes(32).toString("base64url"));

function signed(key: string, nonce: string, id: number): string {
	const proof = createHmac("sha256", SECRET)
		.update(["pi-roam-hcloud-host-key-v1", nonce, id, key].join("\n"))
		.digest("hex");
	return `${key}\n${proof}\n`;
}

test("host proof binds the SSH key, challenge and Hetzner server ID", () => {
	const reply = signed(HOST_KEY, CHALLENGE, 42);
	assert.equal(parseProof(reply, 42, CHALLENGE, SECRET), HOST_KEY);
	assert.throws(
		() => parseProof(reply, 43, CHALLENGE, SECRET),
		/No key was trusted/,
	);
	assert.throws(
		() => parseProof(reply, 42, "13".repeat(32), SECRET),
		/No key was trusted/,
	);
	assert.throws(
		() => parseProof(reply, 42, CHALLENGE, randomBytes(32)),
		/No key was trusted/,
	);
	assert.throws(
		() => parseProof(reply.replace("AAPY", "AAPA"), 42, CHALLENGE, SECRET),
		/No key was trusted/,
	);
	assert.throws(
		() => parseProof(`${reply}extra\n`, 42, CHALLENGE, SECRET),
		/invalid bootstrap response/,
	);
});

test("cloud-init prepares a sandboxed, time-limited listener but does not enable it at boot", () => {
	const init = cloudInit(HOST_KEY, SECRET.toString());
	assert.match(
		init,
		/path: \/run\/pi-roam-bootstrap.key\n    permissions: '0600'/,
	);
	assert.match(init, /systemctl start pi-roam-bootstrap.service/);
	assert.doesNotMatch(init, /systemctl enable [^;\n]*pi-roam-bootstrap/);
	assert.match(guestUnit, /RuntimeMaxSec=8min/);
	assert.match(guestUnit, /DynamicUser=yes/);
	assert.doesNotMatch(cloudInit(HOST_KEY), /pi-roam-bootstrap/);
});

test("guest ingress is default-deny and bootstrap only opens a timed firewall element", () => {
	assert.match(firewallRules, /hook input priority filter; policy drop/);
	assert.match(firewallRules, /tcp dport 22 accept/);
	assert.match(
		firewallRules,
		/tcp dport @bootstrap_ports accept\n    tcp dport 48229 drop/,
	);
	assert.doesNotMatch(firewallRules, /flush ruleset/);
	assert.match(firewallUnit, /WantedBy=multi-user.target/);
	assert.match(
		guestUnit,
		/ExecStartPre=\+.*bootstrap_ports \{ 48229 timeout 8m \}/,
	);
	assert.match(
		guestUnit,
		/ExecStopPost=-\+.*delete element.*bootstrap_ports \{ 48229 \}/,
	);
	assert.match(
		cloudInit(HOST_KEY),
		/systemctl enable --now pi-roam-firewall.service/,
	);
});

test("the live Python listener proves its key and only stops for an authenticated request", async () => {
	const dir = await mkdtemp(join(tmpdir(), "prhc-bootstrap-test-"));
	let child: ReturnType<typeof spawn> | undefined;
	let closed: Promise<unknown> | undefined;
	try {
		await Promise.all([
			writeFile(join(dir, "bootstrap"), SECRET, { mode: 0o600 }),
			writeFile(join(dir, "instance"), "42\n"),
			writeFile(join(dir, "host-key"), `${HOST_KEY} guest comment\n`),
		]);
		const loopback = guestProgram
			.replace(`'0.0.0.0', ${BOOTSTRAP_PORT}`, "'127.0.0.1', 0")
			.replace(
				"    server.serve_forever()",
				"    print(server.server_address[1], flush=True)\n    server.serve_forever()",
			);
		child = spawn("python3", ["-I", "-c", loopback], {
			env: { ...process.env, CREDENTIALS_DIRECTORY: dir },
			stdio: ["ignore", "pipe", "inherit"],
		});
		closed = once(child, "close");
		void closed.catch(() => {});
		const stream = child.stdout!;
		const [port] = await once(stream, "data", {
			signal: AbortSignal.timeout(4_000),
		});
		const request = (line: string) =>
			new Promise<string>((resolve, reject) => {
				const socket = createConnection({
					host: "127.0.0.1",
					port: Number(String(port).trim()),
					signal: AbortSignal.timeout(4_000),
				});
				let reply = "";
				socket.once("connect", () => socket.write(`${line}\n`));
				socket.on("data", (value) => {
					reply += String(value);
				});
				socket.once("end", () => resolve(reply));
				socket.once("error", reject);
			});

		const result = await request(CHALLENGE);
		assert.equal(parseProof(result, 42, CHALLENGE, SECRET), HOST_KEY);
		const bogus = stopProof(42, HOST_KEY, randomBytes(32));
		assert.equal(await request(`stop ${bogus.nonce} ${bogus.proof}`), "");
		assert.equal(
			parseProof(await request(CHALLENGE), 42, CHALLENGE, SECRET),
			HOST_KEY,
		);
		const valid = stopProof(42, HOST_KEY, SECRET);
		assert.equal(
			await request(`stop ${valid.nonce} ${valid.proof}`),
			"stopping\n",
		);
		assert.deepEqual(await closed, [0, null]);
		await assert.rejects(request(CHALLENGE), { code: "ECONNREFUSED" });
	} finally {
		child?.kill();
		await closed?.catch(() => {});
		await rm(dir, { recursive: true, force: true });
	}
});
