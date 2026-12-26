import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { catalogResponse } from "./catalog-fixture.ts";

export const TOKEN = "fake_first_hetzner_project_token";
export const ROTATED = "fake_rotated_hetzner_project_token";
export const OTHER = "fake_other_hetzner_project_token";
export const INVALID = "fake_invalid_hetzner_project_token";

export type CloudRequest = {
	url: URL;
	method: string;
	token: string | null;
	init: RequestInit;
};
type Create = { name: string; labels: Record<string, string>; user_data: string };
type Server = Omit<Create, "user_data"> & { id: number; public_net: { ipv4: { ip: string } } };

export function fakeCloud(
	t: TestContext,
	intercept?: (request: CloudRequest, reply: () => Response) => Response | Promise<Response>,
) {
	const servers = new Map<number, Server>();
	const requests: CloudRequest[] = [];
	let id = 41;
	const nativeFetch = fetch;
	t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
		const url = new URL(String(input));
		if (url.hostname !== "api.hetzner.cloud") return nativeFetch(input, init);
		const { pathname, searchParams } = url;
		const method = init.method ?? "GET";
		const token = new Headers(init.headers).get("Authorization")?.replace(/^Bearer /, "") ?? null;
		const request = { url, method, token, init };
		requests.push(request);
		const reply = () => {
			const catalog = method === "GET" && catalogResponse(url);
			if (catalog) return catalog;
			if (pathname === "/v1/servers") {
				if (method === "POST") {
					const { name, labels } = JSON.parse(String(init.body)) as Create;
					const server = { name, labels, id: ++id, public_net: { ipv4: { ip: "127.0.0.1" } } };
					servers.set(id, server);
					return Response.json({ server });
				}
				assert.equal(method, "GET");
				const name = searchParams.get("name");
				return Response.json({ servers: [...servers.values()].filter((server) => !name || server.name === name) });
			}
			const serverId = Number(pathname.match(/^\/v1\/servers\/(\d+)$/)?.[1]);
			assert.ok(serverId, `Unexpected Hetzner request: ${method} ${url}`);
			if (method === "DELETE") return new Response(null, { status: servers.delete(serverId) ? 204 : 404 });
			assert.equal(method, "GET");
			const server = servers.get(serverId);
			return server ? Response.json({ server }) : new Response(null, { status: 404 });
		};
		return intercept ? intercept(request, reply) : reply();
	});
	return { requests, servers };
}
