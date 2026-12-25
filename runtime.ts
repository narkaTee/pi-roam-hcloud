import { createHash, randomBytes, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
	allow,
	arr,
	BACKGROUND_CONTEXT,
	bool,
	constant,
	deny,
	type Context,
	type Ctx,
	type FacetHost,
	method,
	obj,
	type PiRoamPrincipal,
	type Static,
	str,
	ThingId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import {
	callerOfPrincipal,
	givesTo,
	OneThing,
	ServerRuntime,
} from "@earendil-works/pi-roam/v1/server";
import {
	machineAvailable,
	machineGone,
	reconnectMachine,
} from "@earendil-works/pi-roam/v1/server/environments";
import { Secrets, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { BootstrapTrustError, pullHostKey } from "./bootstrap.ts";
import { Catalog } from "./catalog-contract.ts";
import {
	Cloud,
	CloudError,
	FIREWALL_LABEL,
	FIREWALL_VERSION,
	LABEL,
	publicIp,
} from "./cloud.ts";
import {
	ApiToken,
	Connection,
	Fingerprint,
	messages,
	Plan,
	Vm,
	VmId,
	VmView,
} from "./contract.ts";
import { hcloud } from "./plugin.ts";
import {
	type Agent,
	checkBootstrap,
	generateKey,
	openAgent,
	scanVerifiedKey,
	stopBootstrap,
} from "./ssh.ts";
import { Target, Targets } from "./targets-contract.ts";
import { probe } from "./connector.ts";
import { keyed } from "@earendil-works/pi-roam/v1";

const Record = obj({
	plan: Plan,
	vm: VmView,
	apiToken: str(),
	keyToken: str(),
	bootstrapToken: str(),
	publicKey: str(),
	hostKey: str(),
	owner: str(),
	createAttempted: bool(),
});
type Record = Static<typeof Record>;
const defaults: Record = {
	plan: { location: "fsn1", serverType: "cx23" },
	vm: { phase: "new", serverId: 0, ip: "", cloudName: "", detail: "" },
	apiToken: "",
	keyToken: "",
	bootstrapToken: "",
	publicKey: "",
	hostKey: "",
	owner: "",
	createAttempted: false,
};
const Records = hcloud.document("records", {
	schema: Record,
	keyed: true,
	version: 3,
	migrate: (old) => {
		const record = old as Omit<Record, "bootstrapToken"> & {
			bootstrapToken?: string;
		};
		return { ...record, bootstrapToken: record.bootstrapToken ?? "" };
	},
	persist: true,
	initial: () => structuredClone(defaults),
	checkpointWhen: () => true,
});
const ConnectionRecord = obj({
	// Vault locator only, never the token itself.
	secret: str(),
	active: arr(obj({ machine: VmId, name: str(), owner: str() })),
});
const Credentials = hcloud.document("connection", {
	schema: ConnectionRecord,
	version: 1,
	persist: true,
	checkpointWhen: () => true,
	initial: () => ({ secret: "", active: [] }),
});

const OneVm = obj({ machine: VmId });
export const Runtime = hcloud.local("runtime", {
	version: 1,
	params: {},
	members: {
		records: keyed(Record),
		configured: bool(),
		catalog: method(undefined, Catalog),
		saveToken: method(obj({ thing: ThingId, token: ApiToken })),
		setup: method(obj({ machine: VmId, plan: Plan })),
		provision: method(OneVm),
		verify: method(obj({ machine: VmId, fingerprint: Fingerprint })),
		autoVerify: method(OneVm),
		destroy: method(OneVm),
		forget: method(OneVm),
		target: method(OneVm, Target),
	},
});

export function serveRuntime(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(Runtime, (_params, self) => {
		const records = self.document(Records);
		const server = self.registry(ServerRuntime);
		const secrets = self.get(Secrets, {});
		const credentials = self.document(Credentials);
		const connection = self.get(OneThing, { kind: Connection.name });
		// Covers credential replacement and the entire creation/cleanup API operation.
		let cloudTail: Promise<unknown> = Promise.resolve();
		const cloudSerial = <T>(job: () => Promise<T>): Promise<T> => {
			const next = cloudTail.catch(() => {}).then(job);
			cloudTail = next;
			return next;
		};
		const locks = new Map<VmId, Promise<unknown>>();
		const pool = self.open(
			async () => ({
				agents: new Map<VmId, Agent>(),
				bootstraps: new Map<VmId, AbortController>(),
				closed: false,
			}),
			async (value) => {
				value.closed = true;
				for (const controller of value.bootstraps.values()) controller.abort();
				await Promise.allSettled(
					[...value.agents.values()].map((agent) => agent.close()),
				);
			},
		);
		const serial = <T>(machine: VmId, job: () => Promise<T>): Promise<T> => {
			const next = (locks.get(machine) ?? Promise.resolve())
				.catch(() => {})
				.then(job);
			locks.set(machine, next);
			void next
				.finally(() => {
					if (locks.get(machine) === next) locks.delete(machine);
				})
				.catch(() => {});
			return next;
		};
		const read = async (machine: VmId, ctx: Context) => {
			const record = await records.get(machine, ctx);
			if (!record) throw new Error("No saved Hetzner VM record.");
			return record;
		};

		const sharedCloud = <T>(ctx: Context, use: (api: Cloud) => Promise<T>) =>
			cloudSerial(() => {
				const thing = connection.thing.value;
				const token = credentials.value.secret;
				if (!thing || !token)
					throw new Error(
						"Save a Hetzner API token in Global Settings → Hetzner Cloud connection first.",
					);
				return withSecret(
					secrets,
					{ thing, token },
					(bytes) => use(new Cloud(Buffer.from(bytes).toString())),
					ctx,
				);
			});
		const cloud = <T>(
			machine: VmId,
			record: Record,
			ctx: Context,
			use: (api: Cloud) => Promise<T>,
		) => {
			// Older VM entries retain their own vault credential so upgrading does not break their cleanup.
			if (record.apiToken) {
				return withSecret(
					secrets,
					{ thing: machine, token: record.apiToken },
					(bytes) => use(new Cloud(Buffer.from(bytes).toString())),
					ctx,
				);
			}
			return sharedCloud(ctx, use);
		};
		const markCreate = (
			machine: VmId,
			record: Record,
			attempted: boolean,
			ctx: Context,
		) =>
			self.tx(async (tx) => {
				const row = await tx.draft(records, machine);
				row.createAttempted = attempted;
				if (!record.apiToken) {
					const shared = await tx.draft(credentials);
					shared.active = shared.active.filter(
						(entry) => entry.machine !== machine,
					);
					if (attempted)
						shared.active.push({
							machine,
							name: record.vm.cloudName,
							owner: record.owner,
						});
				}
			}, ctx);

		const change = (machine: VmId, ctx: Context, fn: (draft: Record) => void) =>
			records.change(machine, fn, ctx);
		const status = (
			machine: VmId,
			ctx: Context,
			phase: Record["vm"]["phase"],
			detail = "",
		) =>
			change(machine, ctx, (draft) => {
				Object.assign(draft.vm, { phase, detail });
			});
		const closeAgent = async (machine: VmId) => {
			const agent = pool.value.agents.get(machine);
			pool.value.agents.delete(machine);
			await agent?.close();
		};
		const prepared = async (
			machine: VmId,
			record: Record,
			hostKey: string,
			ctx: Context,
		) => {
			const value = pool.value;
			const existing = value.agents.get(machine);
			if (existing?.alive()) return existing.target;
			await closeAgent(machine);
			const agent = await withSecret(
				secrets,
				{ thing: machine, token: record.keyToken },
				(key) => openAgent(record.vm.ip, hostKey, record.publicKey, key),
				ctx,
			);
			if (value.closed) {
				await agent.close();
				throw new Error("Hetzner plugin is closing.");
			}
			value.agents.set(machine, agent);
			return agent.target;
		};
		const finishConnection = async (
			machine: VmId,
			record: Record,
			hostKey: string,
			ctx: Ctx<PiRoamPrincipal>,
		) => {
			await closeAgent(machine);
			try {
				const target = await prepared(machine, record, hostKey, ctx);
				await checkBootstrap(target);
				await probe(target, ctx);
				if (record.vm.hardened && record.bootstrapToken) {
					await withSecret(
						secrets,
						{ thing: machine, token: record.bootstrapToken },
						(secret) =>
							stopBootstrap(target, record.vm.serverId, hostKey, secret),
						ctx,
					);
				}
				await reconnectMachine(machine, ctx);
				await change(machine, ctx, (draft) => {
					draft.hostKey = hostKey;
					draft.bootstrapToken = "";
					Object.assign(draft.vm, { phase: "ready", detail: "" });
				});
			} catch (error) {
				await closeAgent(machine);
				throw error;
			}
			if (record.bootstrapToken)
				await secrets
					.remove({ thing: machine, token: record.bootstrapToken }, ctx)
					.catch(() => {});
		};
		const autoConnect = (machine: VmId) => {
			const value = pool.value;
			if (value.closed || value.bootstraps.has(machine)) return;
			const controller = new AbortController();
			const ctx = withAbortSignal(controller.signal, BACKGROUND_CONTEXT);
			value.bootstraps.set(machine, controller);
			void (async () => {
				const until = Date.now() + 6 * 60_000;
				do {
					const stop = await serial(machine, async () => {
						const record = await read(machine, ctx);
						if (record.vm.phase !== "verify" || !record.bootstrapToken)
							return true;
						let hostKey: string;
						try {
							hostKey = await withSecret(
								secrets,
								{ thing: machine, token: record.bootstrapToken },
								(key) =>
									pullHostKey(
										record.vm.ip,
										record.vm.serverId,
										key,
										controller.signal,
									),
								ctx,
							);
						} catch (error) {
							if (error instanceof BootstrapTrustError) {
								await status(
									machine,
									ctx,
									"verify",
									error.message +
										" Use the Hetzner console to verify manually.",
								);
								return true;
							}
							if (Date.now() >= until) {
								await status(
									machine,
									ctx,
									"verify",
									"Automatic verification could not reach the bootstrap endpoint. Retry or verify from the Hetzner console.",
								);
								return true;
							}
							return false;
						}
						try {
							await server.value.host.root(
								(root) => finishConnection(machine, record, hostKey, root),
								ctx,
							);
						} catch (error) {
							await status(
								machine,
								ctx,
								"verify",
								error instanceof Error
									? error.message
									: "SSH verification failed.",
							);
						}
						return true;
					});
					if (stop) return;
					await sleep(4_000, undefined, { signal: controller.signal });
				} while (!controller.signal.aborted);
			})()
				.catch(() => {})
				.finally(() => {
					if (value.bootstraps.get(machine) === controller)
						value.bootstraps.delete(machine);
				});
		};

		const destroy = async (
			machine: VmId,
			record: Record,
			ctx: Ctx<PiRoamPrincipal>,
		) => {
			if (record.vm.phase === "destroyed") return;
			await status(machine, ctx, "destroying");
			try {
				pool.value.bootstraps.get(machine)?.abort();
				await reconnectMachine(machine, ctx);
				await closeAgent(machine);
				if (record.createAttempted)
					await cloud(machine, record, ctx, async (api) => {
						const server = record.vm.serverId
							? await api.get(record.vm.serverId)
							: await api.find(record.vm.cloudName, record.owner);
						if (server) {
							if (
								record.vm.serverId === 0 &&
								server.labels[LABEL] === record.owner
							) {
								await change(machine, ctx, (draft) => {
									draft.vm.serverId = server.id;
								});
							}
							await api.delete(server, record.owner);
							await api.waitGone(server.id);
						}
						// With no recorded ID, an earlier POST may have timed out before Hetzner committed it.
						else if (!record.vm.serverId)
							throw new Error(
								"No matching server found yet. If a create timed out, check this name in Hetzner before removing the record or retrying cleanup.",
							);
						// Only forget a project binding after we know the server is gone.
						await markCreate(machine, record, false, ctx);
					});
			} catch (error) {
				const detail =
					error instanceof Error
						? error.message
						: "Hetzner did not confirm deletion.";
				await status(machine, ctx, "destroying", detail);
				throw error;
			}
			await status(machine, ctx, "destroyed");
		};
		return {
			records,
			catalog: (ctx) => sharedCloud(ctx, (api) => api.catalog()),
			configured: self.derive([credentials], ([value]) => value.secret !== ""),
			saveToken: ({ thing, token }, ctx) =>
				cloudSerial(async () => {
					const trimmed = token.trim();
					if (!/^[A-Za-z0-9_-]{20,200}$/.test(trimmed)) {
						throw new Error(
							"Enter the API token from your Hetzner Cloud project's Security settings.",
						);
					}
					const api = new Cloud(trimmed);
					await api.checkToken();
					const { secret, active } = credentials.value;
					for (const entry of active) {
						if (!(await api.find(entry.name, entry.owner))) {
							throw new Error(
								`The replacement token cannot see ${entry.name}. Use a token from the same Hetzner project and resolve any pending VM operations before replacing it.`,
							);
						}
					}
					const value = Buffer.from(trimmed);
					try {
						if (secret)
							await secrets.replace({ thing, token: secret, value }, ctx);
						else {
							const saved = await secrets.put({ thing, value }, ctx);
							await credentials.change((draft) => {
								draft.secret = saved;
							}, ctx);
							await secrets.keepOnly({ thing, tokens: [saved] }, ctx);
						}
					} finally {
						value.fill(0);
					}
					return null;
				}),
			setup: ({ machine, plan }, ctx) =>
				serial(machine, async () => {
					if (!credentials.value.secret)
						throw new Error(
							"Save a Hetzner API token in Global Settings → Hetzner Cloud connection first.",
						);
					const key = await generateKey();
					let keyToken: string;
					try {
						keyToken = await secrets.put(
							{ thing: machine, value: key.privateKey },
							ctx,
						);
					} finally {
						key.privateKey.fill(0);
					}
					const bootstrapSecret = Buffer.from(
						randomBytes(32).toString("base64url"),
					);
					let bootstrapToken: string;
					try {
						bootstrapToken = await secrets.put(
							{ thing: machine, value: bootstrapSecret },
							ctx,
						);
					} finally {
						bootstrapSecret.fill(0);
					}
					const owner = randomUUID();
					await change(machine, ctx, (draft) =>
						Object.assign(draft, {
							plan,
							keyToken,
							bootstrapToken,
							owner,
							publicKey: key.publicKey,
							vm: {
								...defaults.vm,
								auto: true,
								cloudName: `pi-${createHash("sha256").update(machine).digest("hex").slice(0, 24)}`,
							},
						}),
					);
					return null;
				}),
			provision: ({ machine }, ctx) =>
				serial(machine, async () => {
					const record = await read(machine, ctx);
					if (
						!["new", "provisioning", "error"].includes(record.vm.phase) ||
						record.vm.serverId
					)
						throw new Error(
							"This VM cannot be provisioned in its current state.",
						);
					await status(machine, ctx, "provisioning");
					let requested = false;
					try {
						const server = await cloud(machine, record, ctx, async (api) => {
							const existing = await api.find(
								record.vm.cloudName,
								record.owner,
							);

							if (!existing) {
								const catalog = await api.catalog();
								if (
									!catalog.offers.some(
										(offer) =>
											offer.location === record.plan.location &&
											offer.serverType === record.plan.serverType &&
											offer.available,
									)
								) {
									throw new Error(
										"Hetzner no longer lists this server type as available and priced in this location. Choose another plan.",
									);
								}
							}

							await markCreate(machine, record, true, ctx);
							if (existing) return existing;
							requested = true;
							try {
								const create = (secret?: string) =>
									api.create(
										record.vm.cloudName,
										record.owner,
										record.plan,
										record.publicKey,
										secret,
									);
								return await (record.bootstrapToken
									? withSecret(
											secrets,
											{ thing: machine, token: record.bootstrapToken },
											(secret) => create(Buffer.from(secret).toString("ascii")),
											ctx,
										)
									: create());
							} catch (error) {
								if (
									!record.createAttempted &&
									error instanceof CloudError &&
									[400, 401, 403, 422].includes(error.status)
								) {
									await markCreate(machine, record, false, ctx);
								}
								throw error;
							}
						});
						await change(machine, ctx, (draft) => {
							draft.vm.serverId = server.id;
						});
						const ip = publicIp(server);
						await change(machine, ctx, (draft) =>
							Object.assign(draft.vm, {
								phase: "verify",
								ip,
								hardened: server.labels[FIREWALL_LABEL] === FIREWALL_VERSION,
								detail: record.bootstrapToken
									? "Waiting for automatic SSH host-key verification."
									: "",
							}),
						);
						if (record.bootstrapToken) autoConnect(machine);
					} catch (error) {
						// A definitive 4xx can be shown as a rejected create. An ambiguous result keeps the reconciliation record.
						const definitive =
							!record.createAttempted &&
							(!requested ||
								(error instanceof CloudError &&
									[400, 401, 403, 422].includes(error.status)));
						await change(machine, ctx, (draft) => {
							Object.assign(draft.vm, {
								phase: definitive ? "new" : "error",
								detail:
									error instanceof Error
										? error.message
										: "Provisioning failed.",
							});
						});
					}
					return null;
				}),
			verify: ({ machine, fingerprint }, ctx) =>
				serial(machine, async () => {
					const record = await read(machine, ctx);
					if (record.vm.phase !== "verify")
						throw new Error("Provision a VM before verifying its SSH key.");
					const hostKey = await scanVerifiedKey(record.vm.ip, fingerprint);
					await finishConnection(machine, record, hostKey, ctx);
					pool.value.bootstraps.get(machine)?.abort();
					return null;
				}),
			autoVerify: ({ machine }, ctx) =>
				serial(machine, async () => {
					const record = await read(machine, ctx);
					if (record.vm.phase !== "verify" || !record.bootstrapToken)
						throw new Error(
							"Automatic verification is not available for this VM. Use the Hetzner console.",
						);
					await status(
						machine,
						ctx,
						"verify",
						"Waiting for automatic SSH host-key verification.",
					);
					autoConnect(machine);
					return null;
				}),
			destroy: ({ machine }, ctx) =>
				serial(machine, async () => {
					const record = await read(machine, ctx);
					await destroy(machine, record, ctx);
					return null;
				}),
			forget: ({ machine }, ctx) =>
				serial(machine, async () => {
					await machineGone(machine, ctx);
					const record = await records.get(machine, ctx);
					if (record) {
						await destroy(machine, record, ctx);
						await secrets.keepOnly({ thing: machine }, ctx);
					}
					await records.retire(machine, ctx);
					return null;
				}),
			target: ({ machine }, ctx) =>
				serial(machine, async () => {
					const record = await read(machine, ctx);
					if (record.vm.phase !== "ready" || !record.hostKey)
						throw new Error(
							"This Hetzner VM is not ready. Open its Settings to provision and verify it.",
						);
					return prepared(machine, record, record.hostKey, ctx);
				}),
		};
	});
	host.serve(
		Targets,
		({ machine }, _principal, _admitted, self) => {
			const runtime = self.get(Runtime, {});
			return { target: (ctx) => runtime.target({ machine }, ctx) };
		},
		{
			admit: ({ machine, workspace }, principal, self) => {
				const no = deny(
					"Not an agent working here",
					messages.message("notWorking"),
				);
				const caller = callerOfPrincipal(principal);
				if (caller.kind !== "agent") return constant(no);
				const yes = allow({});
				return self.derive([givesTo(self, workspace, caller)], ([answers]) => {
					const answer = Object.hasOwn(answers, machine)
						? answers[machine]
						: undefined;
					return answer?.kind === Vm.name && machineAvailable(caller, answer)
						? yes
						: no;
				});
			},
		},
	);
}
