import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { BootstrapTrustError } from "../bootstrap.ts";
import type { GuestConnection } from "../guest.ts";

export const HOST_KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIBfaQ7eW3ANzfjlqv2IKUKLDI4xJ5V1MTpa68aF5AAPY";
export const FINGERPRINT = `SHA256:${"A".repeat(43)}`;
export const AUTO_UNAVAILABLE = "Fixture requires manual verification.";
export const STOP_FAILED = "Fixture could not confirm bootstrap shutdown.";
// A guest that needs manual verification and cannot shut down its listener on the first try.
export function createGuest(): GuestConnection {
	let stopAttempts = 0;
	return {
		async pullHostKey() {
			throw new BootstrapTrustError(AUTO_UNAVAILABLE);
		},
		async scanVerifiedKey(host, fingerprint) {
			assert.equal(host, "127.0.0.1");
			assert.equal(fingerprint, FINGERPRINT);
			return HOST_KEY;
		},
		async check(target) {
			assert.equal(await readFile(target.knownHostsFile, "utf8"), `${target.hostKeyAlias} ${HOST_KEY}\n`);
		},
		async stopBootstrap(_target, instance, hostKey, secret) {
			assert.equal(instance, 42);
			assert.equal(hostKey, HOST_KEY);
			assert.ok(secret.length > 0);
			if (++stopAttempts === 1) throw new Error(STOP_FAILED);
		},
	};
}
