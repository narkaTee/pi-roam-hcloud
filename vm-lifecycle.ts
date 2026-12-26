import { type Cloud, CloudError, LABEL } from "./cloud.ts";
import { DEFAULT_IMAGE, type Plan, type VmView } from "./contract.ts";

export type CloudTransition =
	| { kind: "create-attempted" }
	| { kind: "create-rejected" }
	| { kind: "server-identified"; id: number }
	| { kind: "confirmed-gone" };

type CloudRecord = {
	owner: string;
	createAttempted: boolean;
	vm: Pick<VmView, "serverId" | "cloudName">;
};
type Server = Awaited<ReturnType<Cloud["create"]>>;
type Track = (transition: CloudTransition) => Promise<void>;

/** Identify or create exactly the server for this record. The caller supplies the credential scope,
 * the actual create (which needs guest bootstrap inputs), and durable transition writes. */
export async function ensureServer(
	api: Pick<Cloud, "get" | "find" | "catalog">,
	record: CloudRecord & { plan: Plan },
	create: () => Promise<Server>,
	track: Track,
): Promise<Server> {
	const { serverId, cloudName } = record.vm;
	const existing = serverId ? await api.get(serverId) : await api.find(cloudName, record.owner);
	if (existing) {
		if (existing.labels[LABEL] !== record.owner) throw new Error("Hetzner server does not belong to this VM entry.");
		await track({ kind: "server-identified", id: existing.id });
		return existing;
	}
	// A known ID can be resumed or cleaned up, but must never be replaced implicitly.
	if (serverId) throw new Error("Hetzner no longer lists the server for this entry. Use Destroy VM to remove it.");
	const catalog = await api.catalog();
	const { location, serverType, image = DEFAULT_IMAGE } = record.plan;
	if (
		!catalog.offers.some(
			(offer) =>
				offer.location === location &&
				offer.serverType === serverType &&
				offer.available &&
				offer.images.includes(image),
		)
	) {
		throw new Error(
			"Hetzner no longer lists an available, priced plan for this server type, location, and operating system. Choose another plan.",
		);
	}
	await track({ kind: "create-attempted" });
	let created: Server;
	try {
		created = await create();
	} catch (error) {
		// A current request can fail definitively without resolving a previous ambiguous attempt.
		if (!record.createAttempted && error instanceof CloudError && [400, 401, 403, 422].includes(error.status)) {
			await track({ kind: "create-rejected" });
		}
		throw error;
	}
	await track({ kind: "server-identified", id: created.id });
	return created;
}

export function needsCloudCleanup(record: CloudRecord): boolean {
	return record.createAttempted || !!record.vm.serverId;
}

/** A DELETE acknowledgement is not confirmation; only a known ID with a confirmed absence is. */
export async function removeServer(
	api: Pick<Cloud, "get" | "find" | "delete" | "waitGone">,
	record: CloudRecord,
	track: Track,
): Promise<void> {
	const { serverId, cloudName } = record.vm;
	const server = serverId ? await api.get(serverId) : await api.find(cloudName, record.owner);
	if (server) {
		if (server.labels[LABEL] !== record.owner)
			throw new Error("Refusing to delete a server without this machine's ownership label.");
		if (!serverId) await track({ kind: "server-identified", id: server.id });
		await api.delete(server, record.owner);
		await api.waitGone(server.id);
	} else if (!serverId) {
		// Absence by name is not enough after a POST timed out before Hetzner committed it.
		throw new Error(
			"No matching server found yet. If a create timed out, check this name in Hetzner before removing the record or retrying cleanup.",
		);
	}
	await track({ kind: "confirmed-gone" });
}
