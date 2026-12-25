import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createConnection, isIPv4 } from "node:net";

export const BOOTSTRAP_PORT = 48229;
const DOMAIN = "pi-roam-hcloud-host-key-v1";
const STOP_DOMAIN = `${DOMAIN}-stop`;
const HOST_KEY = /^ssh-ed25519 [A-Za-z0-9+/]{68}$/;

/** Bounded, one-purpose TCP service. The guest never accepts commands or MACs a caller-supplied key. */
export const guestProgram = `import hashlib
import hmac
import os
import pathlib
import re
import socket
import socketserver
import sys
import threading

# Called only after SSH host-key verification. The proof is written to loopback,
# never to an unverified connection by the controller. This client needs no secrets.
if len(sys.argv) == 4 and sys.argv[1] == '--stop':
    nonce, proof = sys.argv[2:]
    if not all(re.fullmatch(r'[0-9a-f]{64}', value) for value in (nonce, proof)):
        raise SystemExit('Invalid stop request')
    try:
        with socket.create_connection(('127.0.0.1', ${BOOTSTRAP_PORT}), timeout=2) as conn:
            conn.sendall(f'stop {nonce} {proof}\\n'.encode('ascii'))
            if conn.makefile('rb').readline(32) != b'stopping\\n':
                raise SystemExit('Bootstrap listener did not accept stop request')
    except ConnectionRefusedError:
        pass  # Already stopped, e.g. because the timeout expired.
    raise SystemExit(0)

credentials = pathlib.Path(os.environ['CREDENTIALS_DIRECTORY'])
secret = (credentials / 'bootstrap').read_bytes().strip()
instance = (credentials / 'instance').read_bytes().strip()
key = b' '.join((credentials / 'host-key').read_bytes().split()[:2])
if not re.fullmatch(rb'[0-9]+', instance) or not re.fullmatch(rb'ssh-ed25519 [A-Za-z0-9+/]{68}', key):
    raise SystemExit('Invalid instance ID or SSH host key')

class Handler(socketserver.StreamRequestHandler):
    def handle(self):
        self.request.settimeout(2)
        try:
            challenge = self.rfile.readline(136)
            stop = re.fullmatch(rb'stop ([0-9a-f]{64}) ([0-9a-f]{64})\\n', challenge)
            if stop:
                nonce, proof = stop.groups()
                message = b'\\n'.join((b'${STOP_DOMAIN}', nonce, instance, key))
                expected = hmac.new(secret, message, hashlib.sha256).hexdigest().encode('ascii')
                if hmac.compare_digest(expected, proof):
                    self.wfile.write(b'stopping\\n')
                    self.server.shutdown()
                return
            if not re.fullmatch(rb'[0-9a-f]{64}\\n', challenge):
                return
            message = b'\\n'.join((b'${DOMAIN}', challenge.strip(), instance, key))
            proof = hmac.new(secret, message, hashlib.sha256).hexdigest().encode('ascii')
            self.wfile.write(key + b'\\n' + proof + b'\\n')
        except OSError:
            pass

class Server(socketserver.ThreadingTCPServer):
    daemon_threads = True
    slots = threading.BoundedSemaphore(12)
    def process_request(self, request, client_address):
        if not self.slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except BaseException:
            self.slots.release()
            raise
    def process_request_thread(self, *args):
        try:
            super().process_request_thread(*args)
        finally:
            self.slots.release()

with Server(('0.0.0.0', ${BOOTSTRAP_PORT}), Handler) as server:
    server.serve_forever()
`;

export const guestUnit = `[Unit]
Description=Temporary Pi Roam SSH host key bootstrap
Requires=pi-roam-firewall.service
After=pi-roam-firewall.service

[Service]
ExecStartPre=+/usr/sbin/nft add element inet pi_roam bootstrap_ports { ${BOOTSTRAP_PORT} timeout 8m }
ExecStopPost=-+/usr/sbin/nft delete element inet pi_roam bootstrap_ports { ${BOOTSTRAP_PORT} }
ExecStart=/usr/bin/python3 -I /usr/local/libexec/pi-roam-bootstrap.py
LoadCredential=bootstrap:/run/pi-roam-bootstrap.key
LoadCredential=instance:/var/lib/cloud/data/instance-id
LoadCredential=host-key:/etc/ssh/ssh_host_ed25519_key.pub
DynamicUser=yes
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
RestrictAddressFamilies=AF_INET AF_NETLINK
RuntimeMaxSec=8min
`;

export function stopProof(
	instance: number,
	hostKey: string,
	secret: Uint8Array,
) {
	if (
		!Number.isSafeInteger(instance) ||
		instance <= 0 ||
		!HOST_KEY.test(hostKey)
	) {
		throw new Error("Invalid SSH bootstrap identity.");
	}
	const nonce = randomBytes(32).toString("hex");
	const proof = createHmac("sha256", secret)
		.update([STOP_DOMAIN, nonce, instance, hostKey].join("\n"))
		.digest("hex");
	return { nonce, proof };
}

export class BootstrapTrustError extends Error {}

export function parseProof(
	response: string,
	instance: number,
	nonce: string,
	secret: Uint8Array,
): string {
	const parts = response.split("\n");
	const [key, proof] = parts;
	if (
		parts.length !== 3 ||
		parts[2] !== "" ||
		!key ||
		!HOST_KEY.test(key) ||
		!proof ||
		!/^[0-9a-f]{64}$/.test(proof)
	) {
		throw new BootstrapTrustError(
			"The VM returned an invalid bootstrap response. No host key was trusted.",
		);
	}
	const expected = createHmac("sha256", secret)
		.update([DOMAIN, nonce, instance, key].join("\n"))
		.digest();
	if (!timingSafeEqual(expected, Buffer.from(proof, "hex"))) {
		throw new BootstrapTrustError(
			"The VM did not prove its SSH host key. No key was trusted.",
		);
	}
	return key;
}

export async function pullHostKey(
	host: string,
	instance: number,
	secret: Uint8Array,
	signal?: AbortSignal,
): Promise<string> {
	if (!isIPv4(host) || !Number.isSafeInteger(instance) || instance <= 0)
		throw new Error("Missing Hetzner VM address or ID.");
	const nonce = randomBytes(32).toString("hex");
	const response = await new Promise<string>((resolve, reject) => {
		const abort = AbortSignal.any([
			AbortSignal.timeout(2_500),
			...(signal ? [signal] : []),
		]);
		const socket = createConnection({
			host,
			port: BOOTSTRAP_PORT,
			signal: abort,
		});
		let bytes = Buffer.alloc(0);
		socket.once("connect", () => socket.write(`${nonce}\n`));
		socket.on("data", (chunk: Buffer) => {
			if (bytes.length + chunk.length > 1024) {
				socket.destroy(
					new BootstrapTrustError(
						"The VM returned an oversized bootstrap response. No host key was trusted.",
					),
				);
			} else {
				bytes = Buffer.concat([bytes, chunk]);
			}
		});
		socket.once("end", () => resolve(bytes.toString("latin1")));
		socket.once("error", reject);
		socket.once("close", () =>
			reject(new Error("The bootstrap connection closed.")),
		);
	});
	return parseProof(response, instance, nonce, secret);
}
