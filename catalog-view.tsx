import { Button, Dropdown, Stack, Text } from "@earendil-works/elanor-react";
import { withAbortSignal } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	RowList,
	RowNote,
	useAction,
	useHeld,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useEffect, useState } from "react";
import { type Catalog, CatalogQuery, type Offer } from "./catalog-contract.ts";
import { messages } from "./contract.ts";

export function useCatalog(enabled: boolean) {
	const hold = useHeld(CatalogQuery, enabled ? {} : undefined, []);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const load = held?.plain.load;
	const { overlap, error } = useAction(held);
	const [request, setRequest] = useState(0);
	const [answer, setAnswer] = useState<{
		load: typeof load;
		request: number;
		catalog: Catalog | undefined;
	}>();
	useEffect(() => {
		if (!load) return;
		const abort = new AbortController();
		void overlap((ctx) => load(withAbortSignal(abort.signal, ctx))).then(
			(result) => {
				if (!abort.signal.aborted)
					setAnswer({
						load,
						request,
						catalog: result.kind === "done" ? result.value : undefined,
					});
			},
		);
		return () => abort.abort();
	}, [load, overlap, request]);
	const settled = answer?.load === load && answer?.request === request;
	return {
		catalog: enabled && settled ? answer?.catalog : undefined,
		loading:
			enabled &&
			(hold.kind === "loading" || (hold.kind === "ready" && !settled)),
		error: hold.kind === "failed" ? hold.error : settled ? error : undefined,
		retry: () => setRequest((previous) => previous + 1),
		retryable: hold.kind === "ready",
	};
}

export function CatalogStatus({
	query,
}: {
	query: ReturnType<typeof useCatalog>;
}) {
	const { t } = useMessages(messages);
	if (query.loading) return <Text role="status">{t("catalogLoading")}</Text>;
	return (
		<Stack align="start" gap="small">
			<RowNote>{t("catalogFailed")}</RowNote>
			<ErrorLine text={query.error} />
			{query.retryable && (
				<Button hierarchy="secondary" onClick={query.retry}>
					{t("retryCatalog")}
				</Button>
			)}
		</Stack>
	);
}

export function CatalogSelect({
	label,
	placeholder,
	value,
	items,
	disabled,
	onPick,
}: {
	label: string;
	placeholder: string;
	value: string | null;
	items: {
		value: string;
		label: string;
		details?: ReactNode;
		disabled?: boolean;
	}[];
	disabled: boolean;
	onPick: (value: string) => void;
}) {
	return (
		<Dropdown.Root<string>
			value={value}
			items={items}
			disabled={disabled}
			onValueChange={(next) => {
				if (next !== null) onPick(next);
			}}
		>
			<Stack align="stretch" gap="xSmall">
				<Dropdown.Label>{label}</Dropdown.Label>
				<Dropdown.Trigger>
					<Dropdown.Value placeholder={placeholder} />
					<Dropdown.Icon />
				</Dropdown.Trigger>
			</Stack>
			<Dropdown.Portal>
				<Dropdown.Positioner alignItemWithTrigger={false}>
					<Dropdown.Popup>
						<Dropdown.ScrollUpArrow />
						<Dropdown.List>
							{items.map((item) => (
								<Dropdown.Item
									key={item.value}
									value={item.value}
									disabled={item.disabled}
								>
									<Stack align="start" gap="xxSmall">
										<Dropdown.ItemText>{item.label}</Dropdown.ItemText>
										{item.details}
									</Stack>
									<Dropdown.ItemIndicator />
								</Dropdown.Item>
							))}
						</Dropdown.List>
						<Dropdown.ScrollDownArrow />
					</Dropdown.Popup>
				</Dropdown.Positioner>
			</Dropdown.Portal>
		</Dropdown.Root>
	);
}

export function quote(currency: string, amount: string) {
	return new Intl.NumberFormat(undefined, {
		style: "currency",
		currency,
		maximumFractionDigits: 12,
	}).format(Number(amount));
}

export function OfferDetails({
	offer,
	currency,
}: {
	offer: Offer;
	currency: string;
}) {
	const { t } = useMessages(messages);
	return (
		<Stack gap="small" align="stretch">
			<RowList>
				<ValueRow
					label={t("resources")}
					value={t("hardware", offer.cores, offer.memory, offer.disk)}
				/>
				<ValueRow
					label={t("architecture")}
					value={
						offer.architecture === "arm"
							? t("armArchitecture")
							: offer.architecture === "x86"
								? t("x86Architecture")
								: offer.architecture
					}
				/>
				<ValueRow
					label={t("cpuType")}
					value={
						offer.cpuType === "dedicated"
							? t("dedicatedCpu")
							: offer.cpuType === "shared"
								? t("sharedCpu")
								: offer.cpuType
					}
				/>
				<ValueRow
					label={t("hourly")}
					value={quote(currency, offer.total.hourly)}
				/>
				<ValueRow
					label={t("monthly")}
					value={quote(currency, offer.total.monthly)}
				/>
			</RowList>
			<RowNote>
				{t(
					"quoteNote",
					quote(currency, offer.ipv4.hourly),
					quote(currency, offer.ipv4.monthly),
				)}
			</RowNote>
		</Stack>
	);
}
