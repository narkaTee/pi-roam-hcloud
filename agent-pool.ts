import type { VmId } from "./contract.ts";
import type { Agent } from "./ssh.ts";
import type { Target } from "./targets-contract.ts";

/** Owns one SSH agent per VM. The caller serializes operations for a VM. */
export class AgentPool {
	readonly #agents = new Map<VmId, Agent>();
	#closed = false;

	async getOrOpen(machine: VmId, open: () => Promise<Agent>): Promise<Target> {
		this.#requireOpen();
		const existing = this.#agents.get(machine);
		if (existing?.alive()) return existing.target;
		await this.close(machine);
		this.#requireOpen();
		const agent = await open();
		if (this.#closed) await agent.close();
		this.#requireOpen();
		this.#agents.set(machine, agent);
		return agent.target;
	}

	async close(machine: VmId): Promise<void> {
		const agent = this.#agents.get(machine);
		this.#agents.delete(machine);
		await agent?.close();
	}

	async closeAll(): Promise<void> {
		this.#closed = true;
		await Promise.allSettled(Array.from(this.#agents.keys(), (machine) => this.close(machine)));
	}

	#requireOpen(): void {
		if (this.#closed) throw new Error("Hetzner plugin is closing.");
	}
}
