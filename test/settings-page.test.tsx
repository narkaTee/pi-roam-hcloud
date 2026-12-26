import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, standIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { AddThing, type MakeState, useThing } from "@earendil-works/pi-roam/v1/web";
import { waitFor, within } from "@testing-library/dom";
import { useState } from "react";
import { CatalogQuery } from "../catalog-contract.ts";
import { Connection, type Plan, Vm, type VmView } from "../contract.ts";
import web, { CONNECTION_READ, ConnectionSettings, VM_READ, VmMake, VmSettings } from "../web.tsx";
import { catalog } from "./catalog-fixture.ts";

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

async function opened({ failDelete = false } = {}) {
	const current = standInValue(vm);
	const configured = standInValue<boolean>(false);
	page = await pageStandIns(
		{
			as: { person: owner, name: "Owner", owner: true },
			builtIns: ["things", "transcript", "mentions", "preferences", "environments"],
			facets: [{ name: "pi-roam-hcloud", facet: web }],
			kinds: [Vm],
			answers: (call) => (call.method === "makeThing" ? { thing: machine } : undefined),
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
				{
					serve: (host) =>
						host.serve(CatalogQuery, () => ({ load: async () => catalog }), {
							admit: () => constant(allow({})),
						}),
				},
				standIn(Vm, ({ self }) => ({
					status: standInValue<"unavailable" | "ready">("unavailable").watch(self),
					plan: () => standInValue(plan).watch(self),
					vm: () => current.watch(self),
					provision: async () => null,
					verify: async () => null,
					autoVerify: async () => null,
					destroy: async () => {
						if (failDelete) {
							current.set({
								...vm,
								phase: "destroying",
								detail: "Hetzner API returned HTTP 503.",
							});
							throw new Error("Hetzner API returned HTTP 503.");
						}
						page?.behavior.setThings(workspace, [
							{
								thing: connection,
								kind: Connection.name,
								name: "Connection",
								ticks: ["credential"],
							},
						]);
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
		<VmSettings held={data.held} kept={null} readOnly={false} route={route} thing={machine} workspace={workspace} />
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

test("location filters the plans and shows resources and total prices before creation", async () => {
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
	const location = await on.screen.findByRole("combobox", { name: "Location" });
	assert.match(location.textContent ?? "", /Falkenstein/);
	await on.screen.findByText("Monthly cap");
	assert.ok(on.screen.getByText("€4.59"));
	await on.user.click(location);
	await on.user.click(await on.screen.findByRole("option", { name: "Helsinki, FI (hel1)" }));
	await waitFor(() => assert.equal(state?.kind, "missing"));
	await on.user.click(on.screen.getByRole("combobox", { name: "Server type" }));
	assert.equal(on.screen.queryByRole("option", { name: /CX23/ }), null);
	assert.equal((await on.screen.findByRole("option", { name: /CAX11/ })).getAttribute("aria-disabled"), "true");
	await on.user.click(on.screen.getByRole("option", { name: /CX33/ }));
	await waitFor(() =>
		assert.deepEqual(state, {
			kind: "ready",
			input: { location: "hel1", serverType: "cx33", image: "debian-13" },
		}),
	);
	assert.ok(within(on.screen.getByRole("list")).getByText("4 vCPU · 8 GB RAM · 80 GB disk"));
	assert.ok(on.screen.getByText("€0.013"));
	assert.ok(on.screen.getByText("€7.35"));
});

test("Arm64 filters out x86 plans, clears the previous selection, and submits the selected CAX plan", async () => {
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
	await waitFor(() =>
		assert.deepEqual(state, {
			kind: "ready",
			input: { location: "fsn1", serverType: "cx23", image: "debian-13" },
		}),
	);
	const architecture = await on.screen.findByRole("combobox", { name: "Architecture" });
	await on.user.click(architecture);
	await on.user.click(await on.screen.findByRole("option", { name: "Arm64 (AArch64)" }));
	await waitFor(() => assert.equal(state?.kind, "missing"));
	const serverType = on.screen.getByRole("combobox", { name: "Server type" });
	await on.user.click(serverType);
	assert.equal(on.screen.queryByRole("option", { name: /CX23/ }), null);
	await on.user.click(await on.screen.findByRole("option", { name: /CAX11/ }));
	await waitFor(() =>
		assert.deepEqual(state, {
			kind: "ready",
			input: { location: "fsn1", serverType: "cax11", image: "debian-13" },
		}),
	);
	assert.ok(on.screen.getByText("€4.80"));
	await on.user.click(on.screen.getByRole("combobox", { name: "Location" }));
	await on.user.click(await on.screen.findByRole("option", { name: /Helsinki/ }));
	await on.screen.findByText(/No priced Debian 13 plans for Arm64.*Try another location/);
	await waitFor(() => assert.equal(state?.kind, "missing"));
	await on.user.click(on.screen.getByRole("combobox", { name: "Operating system" }));
	await on.user.click(await on.screen.findByRole("option", { name: "Ubuntu 24.04 LTS" }));
	await on.screen.findByText(/No priced Ubuntu 24\.04 LTS plans for Arm64.*in your project/);
	await waitFor(() => assert.equal(state?.kind, "missing"));
});

test("the native Make sheet submits the priced plan and hands the new VM back to the tab host", async () => {
	const on = await opened();
	on.behavior.setMakes(workspace, [Vm.name]);
	const here = on.history.url;
	const added: unknown[] = [];
	function ProvisionPane() {
		const [adding, setAdding] = useState(true);
		return adding ? (
			<AddThing
				workspace={workspace}
				onClose={() => setAdding(false)}
				onAdded={(thing) => {
					added.push(thing);
					setAdding(false);
				}}
			/>
		) : null;
	}
	on.render(<ProvisionPane />);
	await on.user.click(await on.screen.findByRole("button", { name: /Hetzner Cloud VM/ }));
	const submit = await on.screen.findByRole("button", { name: "Make" });
	await on.screen.findByText("€4.59");
	assert.ok(on.screen.getByText(/provision a billable Hetzner server/));
	await on.user.click(on.screen.getByRole("combobox", { name: "Operating system" }));
	await on.user.click(await on.screen.findByRole("option", { name: "Ubuntu 24.04 LTS" }));
	await on.user.click(submit);
	await waitFor(() => assert.deepEqual(added, [{ kind: "thing", thing: machine }]));
	assert.equal(on.screen.queryByRole("dialog"), null);
	assert.equal(on.history.url, here);
	assert.deepEqual(
		on.log.calls.filter(({ method }) => method === "makeThing").map(({ args }) => args),
		[{ kind: Vm.name, name: "Hetzner Cloud VM", input: { ...plan, image: "ubuntu-24.04" } }],
	);
});

test("manual SSH verification remains available inside the native disclosure", async () => {
	const on = await opened();
	on.render(<MachineView />);
	await on.screen.findByText("Verifying SSH");
	assert.equal(on.screen.queryByLabelText("Console fingerprint"), null);
	await on.user.click(await on.screen.findByRole("button", { name: "Verify manually" }));
	const fingerprint = `SHA256:${"A".repeat(43)}`;
	await on.user.type(await on.screen.findByLabelText("Console fingerprint"), fingerprint);
	await on.user.click(on.screen.getByRole("button", { name: "Verify and connect" }));
	await waitFor(() => assert.deepEqual(on.log.calls.find(({ method }) => method === "verify")?.args, { fingerprint }));
});

test("destroy recommends cloud cleanup and waits for native confirmation", async () => {
	const on = await opened();
	on.render(<MachineView />);
	await on.screen.findByText("Prefer Destroy VM. Pi Roam’s Delete can only attempt cleanup once.");
	await on.user.click(await on.screen.findByRole("button", { name: "Destroy VM" }));
	const dialog = await on.screen.findByRole("dialog", {
		name: "Destroy this VM?",
	});
	assert.ok(!on.log.calls.some(({ method }) => method === "destroy"));
	await on.user.click(within(dialog).getByRole("button", { name: "Destroy VM" }));
	await waitFor(() => assert.equal(on.screen.queryByText("Verifying SSH"), null));
	assert.ok(on.log.calls.some(({ method }) => method === "destroy"));
});

test("a failed deletion stays visible and can be retried", async () => {
	const on = await opened({ failDelete: true });
	on.render(<MachineView />);
	await on.user.click(await on.screen.findByRole("button", { name: "Destroy VM" }));
	const dialog = await on.screen.findByRole("dialog", {
		name: "Destroy this VM?",
	});
	await on.user.click(within(dialog).getByRole("button", { name: "Destroy VM" }));
	await on.screen.findByText("Deletion not confirmed");
	assert.ok(on.screen.getAllByText(/Hetzner API returned HTTP 503/).length > 0);
	assert.ok(within(dialog).getByRole("button", { name: "Retry deletion" }));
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
	assert.deepEqual(on.log.calls.find(({ method }) => method === "saveToken")?.args, { token });
	assert.equal(on.screen.getByLabelText<HTMLInputElement>("Replacement API token").value, "");
});
