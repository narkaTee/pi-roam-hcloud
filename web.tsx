import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	KeyIcon,
	MemoryIcon,
	type MakeProps,
	thingPage,
	type ThingSettingsProps,
	useAction,
	useMakeState,
} from "@earendil-works/pi-roam/v1/web";
import { MachineSettingsExtras } from "@earendil-works/pi-roam/v1/web/environments";
import { useRef, useState } from "react";
import { Connection, messages, type Plan, Vm } from "./contract.ts";

const READ = ["plan", "vm"] as const;
const slug = /^[a-z0-9][a-z0-9-]{0,39}$/;
const fingerprintPattern = /^SHA256:[A-Za-z0-9+/]{43}$/;

function Make({ onState, blocked, prefill }: MakeProps<Plan>) {
	const [location, setLocation] = useState(prefill?.location ?? "fsn1");
	const [serverType, setServerType] = useState(prefill?.serverType ?? "cx23");
	useMakeState(
		onState,
		() =>
			slug.test(location) && slug.test(serverType)
				? { kind: "ready", input: { location, serverType } }
				: {
						kind: "missing",
						line: "Enter a Hetzner location and server type.",
					},
		[location, serverType],
	);
	return (
		<fieldset disabled={blocked}>
			<legend>New Debian 13 machine</legend>
			<p>
				Creating this Pi entry does not start billing. Open its Settings
				afterward to provision the server.
			</p>
			<p>
				<label>
					Location{" "}
					<input
						value={location}
						onChange={(event) => setLocation(event.target.value)}
					/>
				</label>
			</p>
			<p>
				<label>
					Server type{" "}
					<input
						value={serverType}
						onChange={(event) => setServerType(event.target.value)}
					/>
				</label>
			</p>
		</fieldset>
	);
}

function Settings({
	held,
	readOnly,
	thing,
	workspace,
}: ThingSettingsProps<typeof Vm, typeof READ>) {
	const { vm, plan } = held.data;
	const manage = readOnly ? undefined : held.can.manage;
	const action = useAction(held);
	const [fingerprint, setFingerprint] = useState("");
	const [confirmed, setConfirmed] = useState(false);
	return (
		<>
			<p>
				{plan.serverType} · {plan.location} · Debian 13
			</p>
			<p>
				State: {vm.phase}
				{vm.ip ? ` · ${vm.ip}` : ""}
				{vm.serverId ? ` · Hetzner #${vm.serverId}` : ""}
			</p>
			<p>
				Cloud server name: <code>{vm.cloudName}</code>
			</p>
			{vm.detail && <ErrorLine text={vm.detail} />}
			<ErrorLine text={action.error} />
			{manage &&
				!vm.serverId &&
				["new", "provisioning", "error"].includes(vm.phase) && (
					<>
						<p>
							Check the price and availability in Hetzner Cloud before
							provisioning. Hetzner bills the VM until it is deleted.
						</p>
						<button
							type="button"
							disabled={action.pending}
							onClick={() => void action.run((ctx) => manage.provision(ctx))}
						>
							Provision VM
						</button>
					</>
				)}
			{manage && vm.phase === "verify" && vm.auto && (
				<p>
					<button
						type="button"
						disabled={action.pending}
						onClick={() => void action.run((ctx) => manage.autoVerify(ctx))}
					>
						Retry automatic verification
					</button>
				</p>
			)}

			{manage && vm.phase === "verify" && (
				<>
					<p>
						For manual verification, open this server’s console in Hetzner
						Cloud. After setup completes, copy the ED25519 fingerprint printed
						next to “Pi Roam”.
					</p>
					<label>
						Console fingerprint{" "}
						<input
							value={fingerprint}
							disabled={action.pending}
							onChange={(event) => setFingerprint(event.target.value)}
						/>
					</label>
					<button
						type="button"
						disabled={
							action.pending || !fingerprintPattern.test(fingerprint.trim())
						}
						onClick={() =>
							void action.run((ctx) =>
								manage.verify({ fingerprint: fingerprint.trim() }, ctx),
							)
						}
					>
						Verify and connect
					</button>
				</>
			)}
			{vm.phase === "ready" && (
				<p>
					Use this machine in a session with folder <code>/home/piworker</code>.
				</p>
			)}
			{manage && vm.phase !== "new" && vm.phase !== "destroyed" && (
				<p>
					<label>
						<input
							type="checkbox"
							checked={confirmed}
							disabled={action.pending}
							onChange={(event) => setConfirmed(event.target.checked)}
						/>{" "}
						Permanently delete this VM and its disk
					</label>{" "}
					<button
						type="button"
						disabled={!confirmed || action.pending}
						onClick={() => void action.run((ctx) => manage.destroy(ctx))}
					>
						Destroy VM
					</button>
				</p>
			)}
			{vm.phase === "ready" && (
				<MachineSettingsExtras
					machine={thing}
					workspace={workspace}
					readOnly={readOnly}
				/>
			)}
		</>
	);
}

const CONNECTION_READ = ["configured"] as const;

function ConnectionSettings({
	held,
	readOnly,
}: ThingSettingsProps<typeof Connection, typeof CONNECTION_READ>) {
	const access = readOnly ? undefined : held.can.credential;
	const action = useAction(held);
	const field = useRef<HTMLInputElement>(null);
	const [problem, setProblem] = useState("");
	const configured = held.data.configured;
	return (
		<>
			<p>
				{configured
					? "A Hetzner API token is saved in Pi’s vault."
					: "No Hetzner API token is saved."}
			</p>
			{access && (
				<form
					autoComplete="off"
					onSubmit={(event) => {
						event.preventDefault();
						const token = field.current?.value.trim() ?? "";
						if (!/^[A-Za-z0-9_-]{20,200}$/.test(token)) {
							setProblem("Enter a Hetzner Cloud API token.");
							return;
						}
						setProblem("");
						if (field.current) field.current.value = "";
						void action.run((ctx) => access.saveToken({ token }, ctx));
					}}
				>
					<p>
						Create a read/write API token in your Hetzner project’s Security
						settings. Pi checks that it can reach the API before saving it. The
						token is not shown again.
					</p>
					<label>
						{configured ? "Replacement API token" : "API token"}{" "}
						<input
							ref={field}
							type="password"
							autoComplete="new-password"
							maxLength={256}
							required
							disabled={action.pending}
						/>
					</label>{" "}
					<button type="submit" disabled={action.pending}>
						{configured ? "Replace token" : "Save token"}
					</button>
					{problem && <ErrorLine text={problem} />}
					<ErrorLine text={action.error} />
				</form>
			)}
		</>
	);
}

export default defineFacet((_host, self) => {
	thingPage(self, Connection, {
		title: messages.message("connection"),
		icon: KeyIcon,
		views: [],
		configuration: true,
		settings: { component: ConnectionSettings, read: CONNECTION_READ },
	});
	thingPage(self, Vm, {
		title: messages.message("title"),
		icon: MemoryIcon,
		views: [],
		configuration: true,
		make: { component: Make },
		settings: { component: Settings, read: READ },
	});
	self.contribute(Translations, messages.translations);
});
