import { Accessibility, Check, Mic, Monitor, Video } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useScopedT } from "@/contexts/I18nContext";

type PermissionsApi = Window["electronAPI"]["permissions"];
type Snapshot = Awaited<ReturnType<PermissionsApi["get"]>>;
type Kind = Parameters<PermissionsApi["request"]>[0];
type Status = Snapshot["screen"];

/**
 * How often the statuses are re-read while the window is open. The user changes them in
 * System Settings, which tells no one, so polling is the only way to follow along; each
 * Screen Recording read spawns a short-lived helper, which is cheap at this rate.
 */
export const PERMISSIONS_POLL_MS = 500;

/** Screen Recording also covers system audio, and is the only one a recording needs. */
const ROWS = [
	{ kind: "screen", level: "required", Icon: Monitor },
	{ kind: "accessibility", level: "recommended", Icon: Accessibility },
	{ kind: "microphone", level: "optional", Icon: Mic },
	{ kind: "camera", level: "optional", Icon: Video },
] as const;

/**
 * From macOS 15, any app that uses ScreenCaptureKit outside Apple's system picker gets an
 * alert asking whether it may "bypass the system private window picker", on top of the
 * Screen Recording grant and again periodically. It cannot be raised on demand (replayd
 * shows it on its own schedule, whatever the last answer was), and its approval cannot be
 * read, so it cannot be a row with a status. What the window can do is say it is coming,
 * and which button to press, before the first recording meets it.
 */
const RECURRING_SCREEN_ALERT_FROM_MACOS = 15;

export function PermissionsWindow() {
	const t = useScopedT("launch");
	const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
	const [busy, setBusy] = useState<Kind | null>(null);
	const mounted = useRef(true);

	const refresh = useCallback(async () => {
		try {
			const next = await window.electronAPI.permissions.get();
			if (mounted.current) {
				setSnapshot(next);
			}
		} catch (error) {
			console.warn("[permissions] read failed:", error);
		}
	}, []);

	useEffect(() => {
		mounted.current = true;
		let timer: number | undefined;
		// Sequential rather than setInterval: a slow read must not stack up behind itself.
		const tick = async () => {
			await refresh();
			if (mounted.current) {
				timer = window.setTimeout(tick, PERMISSIONS_POLL_MS);
			}
		};
		void tick();
		return () => {
			mounted.current = false;
			window.clearTimeout(timer);
		};
	}, [refresh]);

	const act = useCallback(
		async (kind: Kind, status: Status) => {
			setBusy(kind);
			try {
				if (status === "denied") {
					await window.electronAPI.permissions.openSettings(kind);
				} else {
					await window.electronAPI.permissions.request(kind);
				}
				await refresh();
			} finally {
				if (mounted.current) {
					setBusy(null);
				}
			}
		},
		[refresh],
	);

	if (!snapshot) {
		return <div className="h-screen bg-[var(--recorder-bg)]" />;
	}

	const needsRelaunch = snapshot.screen === "granted" && snapshot.screenRequiresRelaunch;
	const screenReady = snapshot.screen === "granted" && !needsRelaunch;

	return (
		<div className="flex h-screen flex-col bg-[var(--recorder-bg)] px-7 pt-8 pb-6 text-[var(--recorder-ink)] select-none">
			<h1 className="text-[20px] font-normal tracking-tight">{t("permissions.title")}</h1>
			<p className="mt-1.5 text-[13px] leading-5 text-[var(--recorder-muted)]">
				{t("permissions.subtitle")}
			</p>

			<ul className="mt-5 border-t border-[var(--recorder-line)]">
				{ROWS.map(({ kind, level, Icon }) => {
					const status = snapshot[kind];
					return (
						<li
							key={kind}
							data-testid={`permission-${kind}`}
							data-status={status}
							className="flex gap-3.5 border-b border-[var(--recorder-line)] py-3.5"
						>
							<Icon
								size={16}
								strokeWidth={1.5}
								className="mt-0.5 shrink-0 text-[var(--recorder-muted)]"
								aria-hidden
							/>
							<div className="min-w-0 flex-1">
								<p className="text-[13px] leading-5">
									{t(`permissions.rows.${kind}.name`)}
									<span className="ml-2 text-[12px] text-[var(--recorder-muted)]">
										{t(`permissions.level.${level}`)}
									</span>
								</p>
								<p className="text-[12.5px] leading-[18px] text-[var(--recorder-muted)]">
									{t(`permissions.rows.${kind}.description`)}
								</p>
								{kind === "screen" && (
									<ScreenHelp snapshot={snapshot} needsRelaunch={needsRelaunch} t={t} />
								)}
							</div>
							<PermissionAction
								kind={kind}
								status={status}
								busy={busy === kind}
								onAct={() => void act(kind, status)}
								t={t}
							/>
						</li>
					);
				})}
			</ul>

			<div className="mt-auto flex items-center justify-between gap-4 pt-5">
				<p className="text-[12.5px] leading-[18px] text-[var(--recorder-muted)]">
					{screenReady ? t("permissions.footer.ready") : t("permissions.footer.screenRequired")}
				</p>
				<button
					type="button"
					data-testid={needsRelaunch ? "permissions-relaunch" : "permissions-start"}
					disabled={!screenReady && !needsRelaunch}
					onClick={() =>
						void (needsRelaunch
							? window.electronAPI.permissions.relaunch()
							: window.electronAPI.permissions.close())
					}
					className="h-9 shrink-0 rounded-full bg-[var(--recorder-ink)] px-5 text-[13px] font-medium text-[var(--recorder-bg)] transition-colors duration-150 hover:bg-[var(--recorder-hover)] disabled:cursor-not-allowed disabled:opacity-40"
				>
					{t(needsRelaunch ? "permissions.actions.restart" : "permissions.actions.start")}
				</button>
			</div>
		</div>
	);
}

type T = ReturnType<typeof useScopedT>;

function PermissionAction({
	kind,
	status,
	busy,
	onAct,
	t,
}: {
	kind: Kind;
	status: Status;
	busy: boolean;
	onAct: () => void;
	t: T;
}) {
	if (status === "granted") {
		return (
			<span className="flex h-7 shrink-0 items-center gap-1.5 text-[13px]">
				<Check size={16} strokeWidth={1.5} aria-hidden />
				{t("permissions.status.granted")}
			</span>
		);
	}
	if (status === "restricted") {
		return (
			<span className="max-w-[120px] shrink-0 text-right text-[12.5px] leading-[18px] text-[var(--recorder-muted)]">
				{t("permissions.status.restricted")}
			</span>
		);
	}

	// Screen Recording's first step says "Continue", not "Allow": macOS' own prompt has no
	// Allow button, only a way into System Settings, and the label must not promise one.
	const label =
		status === "denied"
			? t("permissions.actions.openSettings")
			: kind === "screen"
				? t("permissions.actions.continue")
				: t("permissions.actions.allow");

	return (
		<button
			type="button"
			data-testid={`permission-${kind}-action`}
			disabled={busy}
			onClick={onAct}
			className="h-7 shrink-0 rounded-full border border-[var(--recorder-line)] px-3.5 text-[13px] transition-colors duration-150 hover:bg-[var(--recorder-active)] disabled:opacity-40"
		>
			{label}
		</button>
	);
}

function ScreenHelp({
	snapshot,
	needsRelaunch,
	t,
}: {
	snapshot: Snapshot;
	needsRelaunch: boolean;
	t: T;
}) {
	const lines: string[] = [];
	if (needsRelaunch) {
		lines.push(t("permissions.help.screenRestart"));
	} else if (snapshot.screen === "denied") {
		lines.push(t("permissions.help.screenSettings"), t("permissions.help.screenNotListed"));
	} else if (snapshot.screen === "not-requested") {
		lines.push(t("permissions.help.screenPrompt"));
	}
	if (snapshot.screen === "granted" && snapshot.macosMajor >= RECURRING_SCREEN_ALERT_FROM_MACOS) {
		lines.push(t("permissions.help.screenRecurring"));
	}
	if (lines.length === 0) {
		return null;
	}
	return lines.map((line) => (
		<p key={line} className="mt-1.5 text-[12.5px] leading-[18px] text-[var(--recorder-muted)]">
			{line}
		</p>
	));
}
