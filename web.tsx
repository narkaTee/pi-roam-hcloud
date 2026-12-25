import {
	Button,
	Chip,
	Collapsible,
	Field,
	Form,
	InlineCode,
	Input,
	Stack,
} from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	ConfirmSheet,
	ErrorLine,
	KeyIcon,
	MemoryIcon,
	type MakeProps,
	RowHeading,
	RowList,
	RowNote,
	thingPage,
	type ThingSettingsProps,
	useAction,
	useMakeState,
	useMe,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { MachineSettingsExtras } from "@earendil-works/pi-roam/v1/web/environments";
import { useRef, useState } from "react";
import {
	Connection,
	messages,
	type Plan,
	Vm,
	type VmView,
} from "./contract.ts";

export const VM_READ = ["plan", "vm"] as const;
export const CONNECTION_READ = ["configured"] as const;
const slug = /^[a-z0-9][a-z0-9-]{0,39}$/;
const fingerprintPattern = /^SHA256:[A-Za-z0-9+/]{43}$/;
const PHASE_LABEL = {
	new: "stateNew",
	provisioning: "stateProvisioning",
	verify: "stateVerify",
	ready: "stateReady",
	destroying: "stateDestroying",
	destroyed: "stateDestroyed",
	error: "stateError",
} as const satisfies Record<VmView["phase"], string>;

export function VmMake({ onState, blocked, prefill }: MakeProps<Plan>) {
	const { t } = useMessages(messages);
	const [location, setLocation] = useState(prefill?.location ?? "fsn1");
	const [serverType, setServerType] = useState(prefill?.serverType ?? "cx23");
	useMakeState(
		onState,
		() =>
			slug.test(location) && slug.test(serverType)
				? { kind: "ready", input: { location, serverType } }
				: { kind: "missing", line: t("makeMissing") },
		[location, serverType, t],
	);
	return (
		<Stack align="stretch" gap="small">
			<RowNote>{t("makeHint")}</RowNote>
			<Field.Root>
				<Field.Label>{t("location")}</Field.Label>
				<Input
					autoComplete="off"
					autoCapitalize="none"
					disabled={blocked}
					onValueChange={setLocation}
					value={location}
				/>
			</Field.Root>
			<Field.Root>
				<Field.Label>{t("serverType")}</Field.Label>
				<Input
					autoComplete="off"
					autoCapitalize="none"
					disabled={blocked}
					onValueChange={setServerType}
					value={serverType}
				/>
			</Field.Root>
		</Stack>
	);
}

export function VmSettings({
	held,
	readOnly,
	thing,
	workspace,
}: ThingSettingsProps<typeof Vm, typeof VM_READ>) {
	const { t } = useMessages(messages);
	const me = useMe();
	const { vm, plan } = held.data;
	const manage = readOnly ? undefined : held.can.manage;
	const action = useAction(held);
	const [fingerprint, setFingerprint] = useState("");
	const [confirmDestroy, setConfirmDestroy] = useState(false);
	const busy = action.pending || confirmDestroy;
	const canProvision =
		manage &&
		me?.kind === "person" &&
		me.owner &&
		!vm.serverId &&
		["new", "provisioning", "error"].includes(vm.phase);
	const canDestroy = manage && vm.phase !== "new" && vm.phase !== "destroyed";
	const semantic =
		vm.phase === "ready"
			? "positive"
			: vm.phase === "error"
				? "negative"
				: "neutral";
	const verify = manage && (
		<Form
			onFormSubmit={() => {
				if (busy || !fingerprintPattern.test(fingerprint.trim())) return;
				void action.run((ctx) =>
					manage.verify({ fingerprint: fingerprint.trim() }, ctx),
				);
			}}
		>
			<Stack align="stretch" gap="small">
				<Field.Root name="fingerprint">
					<Field.Label>{t("fingerprint")}</Field.Label>
					<Input
						autoComplete="off"
						autoCapitalize="none"
						spellCheck={false}
						placeholder="SHA256:…"
						disabled={busy}
						value={fingerprint}
						onValueChange={setFingerprint}
					/>
					<Field.Description>{t("fingerprintHint")}</Field.Description>
				</Field.Root>
				<Stack align="start">
					<Button
						type="submit"
						hierarchy={vm.auto ? "secondary" : "primary"}
						disabled={!fingerprintPattern.test(fingerprint.trim()) || busy}
					>
						{t("verify")}
					</Button>
				</Stack>
			</Stack>
		</Form>
	);
	return (
		<>
			<Stack align="stretch" gap="medium" data-hcloud-vm>
				<Stack align="stretch" gap="small">
					<RowHeading>{t("machineConnection")}</RowHeading>
					<RowList>
						<ValueRow
							label={t("status")}
							value={
								<Chip.Root variant="soft" semantic={semantic} role="status">
									<Chip.Label>{t(PHASE_LABEL[vm.phase])}</Chip.Label>
								</Chip.Root>
							}
						/>
						{vm.ip && (
							<ValueRow
								label={t("ip")}
								value={<InlineCode>{vm.ip}</InlineCode>}
							/>
						)}
						{vm.serverId > 0 && (
							<ValueRow label={t("serverId")} value={vm.serverId} />
						)}
						{vm.phase === "ready" && (
							<ValueRow
								label={t("workFolder")}
								value={<InlineCode>/home/piworker</InlineCode>}
								description={t("workFolderHint")}
							/>
						)}
					</RowList>
					{vm.detail &&
						(vm.phase === "new" || vm.phase === "error" ? (
							<ErrorLine text={vm.detail} />
						) : (
							<RowNote>{vm.detail}</RowNote>
						))}
					{canProvision && (
						<>
							<RowNote>{t("provisionHint")}</RowNote>
							<Stack align="start">
								<Button
									hierarchy="primary"
									pending={action.pending}
									disabled={confirmDestroy}
									onClick={() =>
										void action.run((ctx) => manage.provision(ctx))
									}
								>
									{t("provision")}
								</Button>
							</Stack>
						</>
					)}
					{manage &&
						vm.phase === "verify" &&
						(vm.auto ? (
							<>
								<Stack align="start">
									<Button
										hierarchy="secondary"
										pending={action.pending}
										disabled={confirmDestroy}
										onClick={() =>
											void action.run((ctx) => manage.autoVerify(ctx))
										}
									>
										{t("retryVerify")}
									</Button>
								</Stack>
								<Collapsible.Root>
									<Stack align="stretch" gap="small">
										<Stack align="start">
											<Collapsible.Trigger
												render={<Button hierarchy="tertiary" />}
												disabled={busy}
											>
												{t("manual")}
											</Collapsible.Trigger>
										</Stack>
										<Collapsible.Panel>{verify}</Collapsible.Panel>
									</Stack>
								</Collapsible.Root>
							</>
						) : (
							verify
						))}
					<ErrorLine text={action.error} />
				</Stack>
				<Stack align="stretch" gap="small">
					<RowHeading>{t("machinePlan")}</RowHeading>
					<RowList>
						<ValueRow label={t("image")} value={t("debian")} />
						<ValueRow label={t("location")} value={plan.location} />
						<ValueRow label={t("serverType")} value={plan.serverType} />
						{vm.cloudName && (
							<ValueRow
								label={t("cloudName")}
								value={<InlineCode>{vm.cloudName}</InlineCode>}
							/>
						)}
					</RowList>
				</Stack>
				{canDestroy && (
					<Stack align="start">
						<Button
							hierarchy="secondary"
							semantic="negative"
							disabled={busy}
							onClick={() => setConfirmDestroy(true)}
						>
							{t("destroy")}
						</Button>
					</Stack>
				)}
			</Stack>
			{manage && confirmDestroy && (
				<ConfirmSheet
					title={t("destroyTitle")}
					text={t("destroyText", vm.cloudName)}
					act={t("destroy")}
					onClose={() => setConfirmDestroy(false)}
					onConfirm={(ctx) => manage.destroy(ctx)}
				/>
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

export function ConnectionSettings({
	held,
	readOnly,
}: ThingSettingsProps<typeof Connection, typeof CONNECTION_READ>) {
	const { t } = useMessages(messages);
	const me = useMe();
	const access =
		!readOnly && me?.kind === "person" && me.owner
			? held.can.credential
			: undefined;
	const action = useAction(held);
	const field = useRef<HTMLInputElement>(null);
	const [invalid, setInvalid] = useState(false);
	const configured = held.data.configured;
	return (
		<Stack align="stretch" gap="medium" data-hcloud-connection>
			<RowList>
				<ValueRow
					label={t("apiToken")}
					value={t(configured ? "tokenSaved" : "tokenMissing")}
				/>
			</RowList>
			{access && (
				<Form
					autoComplete="off"
					onFormSubmit={() => {
						if (action.pending) return;
						const token = field.current?.value.trim() ?? "";
						if (!/^[A-Za-z0-9_-]{20,200}$/.test(token)) {
							setInvalid(true);
							field.current?.focus();
							return;
						}
						setInvalid(false);
						if (field.current) field.current.value = "";
						void action.run((ctx) => access.saveToken({ token }, ctx));
					}}
				>
					<Stack align="stretch" gap="small">
						<Field.Root name="token" invalid={invalid}>
							<Field.Label>
								{t(configured ? "newToken" : "apiToken")}
							</Field.Label>
							<Input
								ref={field}
								type="password"
								autoComplete="new-password"
								maxLength={256}
								required
								disabled={action.pending}
								onValueChange={() => setInvalid(false)}
							/>
							<Field.Description>{t("tokenHint")}</Field.Description>
							{invalid && <Field.Error match>{t("tokenInvalid")}</Field.Error>}
						</Field.Root>
						<ErrorLine text={action.error} />
						<Stack align="start">
							<Button
								type="submit"
								hierarchy="primary"
								pending={action.pending}
							>
								{t(configured ? "replaceToken" : "saveToken")}
							</Button>
						</Stack>
					</Stack>
				</Form>
			)}
		</Stack>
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
		make: { component: VmMake },
		settings: { component: VmSettings, read: VM_READ },
	});
	self.contribute(Translations, messages.translations);
});
