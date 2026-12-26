import { Button, Chip, Collapsible, Field, Form, InlineCode, Input, Stack, Text } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	ConfirmSheet,
	ErrorLine,
	KeyIcon,
	type MakeProps,
	MemoryIcon,
	RowHeading,
	RowList,
	RowNote,
	type ThingSettingsProps,
	thingPage,
	useAction,
	useLinks,
	useMakeState,
	useMe,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { MachineSettingsExtras } from "@earendil-works/pi-roam/v1/web/environments";
import { useRef, useState } from "react";
import { CatalogSelect, CatalogStatus, OfferDetails, quote, useCatalog } from "./catalog-view.tsx";
import {
	Connection,
	canProvision,
	DEFAULT_IMAGE,
	messages,
	OS_IMAGES,
	type OsImage,
	type Plan,
	Vm,
	type VmView,
} from "./contract.ts";

const IMAGE_LABEL = { "debian-13": "debian", "ubuntu-24.04": "ubuntu" } as const satisfies Record<OsImage, string>;

export const VM_READ = ["plan", "vm"] as const;
export const CONNECTION_READ = ["configured"] as const;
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
	const me = useMe();
	const owner = me?.kind === "person" && me.owner;
	const query = useCatalog(owner);
	const { catalog } = query;
	const [image, setImage] = useState(prefill?.image ?? DEFAULT_IMAGE);
	const os = t(IMAGE_LABEL[image]);
	const [architecture, setArchitecture] = useState("all");
	const [locationChoice, setLocation] = useState(prefill?.location ?? "fsn1");
	const [typeChoice, setServerType] = useState(prefill?.serverType ?? "cx23");
	const architectureLabel = (value: string) =>
		value === "arm" ? t("armArchitecture") : value === "x86" ? t("x86Architecture") : value;
	const location = catalog?.locations.find((row) => row.name === locationChoice)?.name ?? null;
	const matching =
		catalog?.offers.filter(
			(offer) => offer.images.includes(image) && (architecture === "all" || offer.architecture === architecture),
		) ?? [];
	const availableLocations = new Set(matching.filter((offer) => offer.available).map((offer) => offer.location));
	const offers = matching.filter((offer) => offer.location === location);
	const picked = offers.find((offer) => offer.serverType === typeChoice && offer.available);
	useMakeState(
		onState,
		() =>
			owner && picked
				? {
						kind: "ready",
						input: { location: picked.location, serverType: picked.serverType, image },
					}
				: !me || query.loading
					? { kind: "waiting" }
					: {
							kind: "missing",
							line: t(owner ? "makeMissing" : "ownerCatalog"),
						},
		[picked, image, me, query.loading, owner, t],
	);
	return (
		<Stack align="stretch" gap="small" style={{ paddingBlockEnd: "0.75rem" }}>
			<RowNote>{t("makeHint")}</RowNote>
			{me && !owner ? (
				<RowNote>{t("ownerCatalog")}</RowNote>
			) : !catalog ? (
				<CatalogStatus query={query} />
			) : (
				<>
					<CatalogSelect
						label={t("operatingSystem")}
						placeholder={t("operatingSystem")}
						value={image}
						disabled={blocked}
						items={OS_IMAGES.map((value) => ({ value, label: t(IMAGE_LABEL[value]) }))}
						onPick={(next) => {
							const selected = OS_IMAGES.find((value) => value === next);
							if (!selected || selected === image) return;
							setImage(selected);
							if (!picked?.images.includes(selected)) setServerType("");
						}}
					/>
					<CatalogSelect
						label={t("architecture")}
						placeholder={t("allArchitectures")}
						value={architecture}
						disabled={blocked}
						items={[
							{ value: "all", label: t("allArchitectures") },
							{ value: "arm", label: t("armArchitecture") },
							{ value: "x86", label: t("x86Architecture") },
						]}
						onPick={(next) => {
							if (next === architecture) return;
							setArchitecture(next);
							if (!picked || (next !== "all" && picked.architecture !== next)) {
								setServerType("");
							}
						}}
					/>
					<CatalogSelect
						label={t("location")}
						placeholder={t("pickLocation")}
						value={location}
						disabled={blocked}
						items={catalog.locations.map(({ name, city, country }) => ({
							value: name,
							label: t("locationOption", city, country, name),
							// Keep unavailable locations inspectable, including their disabled offers.
							details: !availableLocations.has(name) ? <Text>{t("unavailable")}</Text> : undefined,
						}))}
						onPick={(next) => {
							if (next !== location) {
								setLocation(next);
								setServerType("");
							}
						}}
					/>
					<CatalogSelect
						label={t("serverType")}
						placeholder={t("pickServerType")}
						value={picked?.serverType ?? null}
						disabled={blocked || !offers.length}
						items={offers.map((offer) => ({
							value: offer.serverType,
							label: offer.serverType.toUpperCase(),
							disabled: !offer.available,
							details: (
								<>
									<Text>{architectureLabel(offer.architecture)}</Text>
									<Text>{t("hardware", offer.cores, offer.memory, offer.disk)}</Text>
									<Text>
										{t(
											"ratePair",
											quote(catalog.currency, offer.total.hourly),
											quote(catalog.currency, offer.total.monthly),
										)}
									</Text>
									{!offer.available && <Text>{t("unavailable")}</Text>}
								</>
							),
						}))}
						onPick={setServerType}
					/>
					{architecture !== "all" && !availableLocations.size ? (
						<RowNote>{t("noArchitectureOffers", os, architectureLabel(architecture))}</RowNote>
					) : (
						location &&
						!availableLocations.has(location) && (
							<RowNote>
								{architecture === "all"
									? t("noOffers", os)
									: t("noArchitectureOffersHere", os, architectureLabel(architecture))}
							</RowNote>
						)
					)}
					{picked && <OfferDetails offer={picked} currency={catalog.currency} />}
				</>
			)}
		</Stack>
	);
}

function PlanQuote({ plan }: { plan: Plan }) {
	const { t } = useMessages(messages);
	const query = useCatalog(true);
	if (!query.catalog) return <CatalogStatus query={query} />;
	const offer = query.catalog.offers.find(
		(item) =>
			item.location === plan.location &&
			item.serverType === plan.serverType &&
			item.images.includes(plan.image ?? DEFAULT_IMAGE),
	);
	return offer ? (
		<>
			<OfferDetails offer={offer} currency={query.catalog.currency} />
			{!offer.available && <RowNote>{t("unavailable")}</RowNote>}
		</>
	) : (
		<RowNote>{t("quoteUnavailable")}</RowNote>
	);
}

export function VmSettings({ held, readOnly, thing, workspace }: ThingSettingsProps<typeof Vm, typeof VM_READ>) {
	const { t } = useMessages(messages);
	const me = useMe();
	const links = useLinks();
	const { vm, plan } = held.data;
	const manage = readOnly ? undefined : held.can.manage;
	const action = useAction(held);
	const [fingerprint, setFingerprint] = useState("");
	const [confirmDestroy, setConfirmDestroy] = useState(false);
	const busy = action.pending || confirmDestroy;
	const showProvision = manage && me?.kind === "person" && me.owner && canProvision(vm);
	const canDestroy = manage && vm.phase !== "new";
	const deletionFailed = vm.phase === "destroying" && !!vm.detail;
	const entryOnly = vm.phase === "destroyed";
	const destroyLabel = t(entryOnly ? "removeEntry" : deletionFailed ? "retryDestroy" : "destroy");
	const semantic = vm.phase === "ready" ? "positive" : vm.phase === "error" || deletionFailed ? "negative" : "neutral";
	const verify = manage && (
		<Form
			onFormSubmit={() => {
				if (busy || !fingerprintPattern.test(fingerprint.trim())) return;
				void action.run((ctx) => manage.verify({ fingerprint: fingerprint.trim() }, ctx));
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
									<Chip.Label>{t(deletionFailed ? "stateDestroyFailed" : PHASE_LABEL[vm.phase])}</Chip.Label>
								</Chip.Root>
							}
						/>
						{vm.ip && <ValueRow label={t("ip")} value={<InlineCode>{vm.ip}</InlineCode>} />}
						{vm.serverId > 0 && <ValueRow label={t("serverId")} value={vm.serverId} />}
						{vm.phase === "ready" && (
							<ValueRow
								label={t("workFolder")}
								value={<InlineCode>/home/piworker</InlineCode>}
								description={t("workFolderHint")}
							/>
						)}
					</RowList>
					{vm.detail &&
						(vm.phase === "new" || vm.phase === "error" || deletionFailed ? (
							<ErrorLine text={vm.detail} />
						) : (
							<RowNote>{vm.detail}</RowNote>
						))}
					{showProvision && (
						<>
							<PlanQuote plan={plan} />
							<RowNote>{t("provisionHint")}</RowNote>
							<Stack align="start">
								<Button
									hierarchy="primary"
									pending={action.pending}
									disabled={confirmDestroy}
									onClick={() => void action.run((ctx) => manage.provision(ctx))}
								>
									{t(vm.serverId ? "resumeProvision" : "provision")}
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
										onClick={() => void action.run((ctx) => manage.autoVerify(ctx))}
									>
										{t("retryVerify")}
									</Button>
								</Stack>
								<Collapsible.Root>
									<Stack align="stretch" gap="small">
										<Stack align="start">
											<Collapsible.Trigger render={<Button hierarchy="tertiary" />} disabled={busy}>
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
						<ValueRow label={t("operatingSystem")} value={t(IMAGE_LABEL[plan.image ?? DEFAULT_IMAGE])} />
						<ValueRow label={t("location")} value={plan.location} />
						<ValueRow label={t("serverType")} value={plan.serverType} />
						{vm.cloudName && <ValueRow label={t("cloudName")} value={<InlineCode>{vm.cloudName}</InlineCode>} />}
					</RowList>
				</Stack>
				{canDestroy && (
					<Stack align="start" gap="xSmall">
						<Button
							hierarchy="secondary"
							semantic="negative"
							disabled={busy}
							onClick={() => setConfirmDestroy(true)}
						>
							{destroyLabel}
						</Button>
						{!entryOnly && <RowNote>{t("destroyHint")}</RowNote>}
					</Stack>
				)}
			</Stack>
			{manage && confirmDestroy && (
				<ConfirmSheet
					title={t(entryOnly ? "removeEntryTitle" : "destroyTitle")}
					text={entryOnly ? t("removeEntryText") : t("destroyText", vm.cloudName)}
					act={destroyLabel}
					onClose={() => setConfirmDestroy(false)}
					onConfirm={async (ctx) => {
						await manage.destroy(ctx);
						if (!ctx.abortSignal?.aborted) links.replace({ kind: "workspace", workspace }, { kind: "settings" });
					}}
				/>
			)}
			{vm.phase === "ready" && <MachineSettingsExtras machine={thing} workspace={workspace} readOnly={readOnly} />}
		</>
	);
}

export function ConnectionSettings({ held, readOnly }: ThingSettingsProps<typeof Connection, typeof CONNECTION_READ>) {
	const { t } = useMessages(messages);
	const me = useMe();
	const access = !readOnly && me?.kind === "person" && me.owner ? held.can.credential : undefined;
	const action = useAction(held);
	const field = useRef<HTMLInputElement>(null);
	const [invalid, setInvalid] = useState(false);
	const configured = held.data.configured;
	return (
		<Stack align="stretch" gap="medium" data-hcloud-connection>
			<RowList>
				<ValueRow label={t("apiToken")} value={t(configured ? "tokenSaved" : "tokenMissing")} />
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
							<Field.Label>{t(configured ? "newToken" : "apiToken")}</Field.Label>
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
							<Button type="submit" hierarchy="primary" pending={action.pending}>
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
