import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { waitFor, within } from "@testing-library/dom";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import {
	type PageStandIns,
	pageStandIns,
	standIn,
	standInValue,
} from "@earendil-works/pi-roam/v1/testing/page";
import { type MakeState, useThing } from "@earendil-works/pi-roam/v1/web";
import { Connection, type Plan, Vm, type VmView } from "../contract.ts";
import web, {
	ConnectionSettings,
	CONNECTION_READ,
	VmMake,
	VmSettings,
	VM_READ,
} from "../web.tsx";

const workspace = ids.workspace("pi");
const machine = ids.thing("vm", Vm);
const connection = ids.thing("connection", Connection);
const owner = ids.person("owner");
const route = { value: undefined, inner: [], go: () => {}, replace: () => {} };
const plan = { location: "fsn1", serverType: "cx23" };
const vm: VmView = {
	phase: "verify",
	serverId: 42,
	ip: "192.0.2.42",
	cloudName: "pi-test-vm",
	detail: "",
	auto: true,
};
let page: PageStandIns | undefined;
afterEach(async () => {
	await page?.close(context);
	page = undefined;
});

async function opened() {
	const current = standInValue(vm);
	const configured = standInValue(false);
	page = await pageStandIns(
		{
			as: { person: owner, name: "Owner", owner: true },
			builtIns: [
				"things",
				"transcript",
				"mentions",
				"preferences",
				"environments",
			],
			facets: [{ name: "pi-roam-hcloud", facet: web }],
			tree: {
				workspace,
				kind: ids.kind("pi.things.pi"),
				name: "Pi",
				things: [
					{
						thing: machine,
						kind: Vm.name,
						name: "VM",
						ticks: ["read", "manage"],
					},
					{
						thing: connection,
						kind: Connection.name,
						name: "Connection",
						ticks: ["credential"],
					},
				],
			},
			serve: [
				standIn(Vm, ({ self }) => ({
					status: standInValue<"unavailable" | "ready">("unavailable").watch(
						self,
					),
					plan: () => standInValue(plan).watch(self),
					vm: () => current.watch(self),
					provision: async () => null,
					verify: async () => null,
					autoVerify: async () => null,
					destroy: async () => {
						current.set({ ...vm, phase: "destroyed" });
						return null;
					},
				})),
				standIn(Connection, ({ self }) => ({
					configured: () => configured.watch(self),
					saveToken: async () => {
						configured.set(true);
						return null;
					},
				})),
			],
		},
		context,
	);
	return page;
}

function MachineView() {
	const data = useThing(Vm, workspace, machine, VM_READ);
	return data.kind === "ready" ? (
		<VmSettings
			held={data.held}
			kept={null}
			readOnly={false}
			route={route}
			thing={machine}
			workspace={workspace}
		/>
	) : null;
}
function ConnectionView() {
	const data = useThing(Connection, workspace, connection, CONNECTION_READ);
	return data.kind === "ready" ? (
		<ConnectionSettings
			held={data.held}
			kept={null}
			readOnly={false}
			route={route}
			thing={connection}
			workspace={workspace}
		/>
	) : null;
}

test("the native creation fields pass their edited plan to the make dialog", async () => {
	const on = await opened();
	let state: MakeState<Plan> | undefined;
	on.render(
		<VmMake
			workspace={workspace}
			blocked={false}
			onState={(next) => {
				state = next;
			}}
		/>,
	);
	const field = await on.screen.findByLabelText<HTMLInputElement>("Location");
	assert.equal(field.value, "fsn1");
	await on.user.clear(field);
	await waitFor(() => assert.equal(state?.kind, "missing"));
	await on.user.type(field, "hel1");
	await waitFor(() =>
		assert.deepEqual(state, {
			kind: "ready",
			input: { location: "hel1", serverType: "cx23" },
		}),
	);
});

test("manual SSH verification remains available inside the native disclosure", async () => {
	const on = await opened();
	on.render(<MachineView />);
	await on.screen.findByText("Verifying SSH");
	assert.equal(on.screen.queryByLabelText("Console fingerprint"), null);
	await on.user.click(
		await on.screen.findByRole("button", { name: "Verify manually" }),
	);
	const fingerprint = `SHA256:${"A".repeat(43)}`;
	await on.user.type(
		await on.screen.findByLabelText("Console fingerprint"),
		fingerprint,
	);
	await on.user.click(
		on.screen.getByRole("button", { name: "Verify and connect" }),
	);
	await waitFor(() =>
		assert.deepEqual(
			on.log.calls.find(({ method }) => method === "verify")?.args,
			{ fingerprint },
		),
	);
});

test("destroy uses the native confirmation sheet and waits for confirmation", async () => {
	const on = await opened();
	on.render(<MachineView />);
	await on.user.click(
		await on.screen.findByRole("button", { name: "Destroy VM" }),
	);
	const dialog = await on.screen.findByRole("dialog", {
		name: "Destroy this VM?",
	});
	assert.ok(!on.log.calls.some(({ method }) => method === "destroy"));
	await on.user.click(
		within(dialog).getByRole("button", { name: "Destroy VM" }),
	);
	await on.screen.findByText("Deleted");
	assert.ok(on.log.calls.some(({ method }) => method === "destroy"));
});

test("token entry is masked, submitted through the native form, and never displayed again", async () => {
	const on = await opened();
	on.render(<ConnectionView />);
	const field = await on.screen.findByLabelText<HTMLInputElement>("API token");
	assert.equal(field.type, "password");
	const token = "fake_hetzner_token_for_page_testing";
	await on.user.type(field, token);
	await on.user.click(on.screen.getByRole("button", { name: "Save token" }));
	await on.screen.findByText("Saved in Pi’s vault");
	assert.deepEqual(
		on.log.calls.find(({ method }) => method === "saveToken")?.args,
		{ token },
	);
	assert.equal(
		on.screen.getByLabelText<HTMLInputElement>("Replacement API token").value,
		"",
	);
});
