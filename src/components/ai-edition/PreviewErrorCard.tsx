import { useScopedT } from "@/contexts/I18nContext";
import styles from "./Preview.module.css";

interface PreviewErrorCardProps {
	/** The MediaError, formatted: the one thing that makes a bug report actionable. */
	detail: string;
	onRetry: () => void;
}

/**
 * Shown over the last good frame when the source under the playhead gave up (#395). A file
 * that moved and one still being written look the same from here, so it does not say which.
 */
export function PreviewErrorCard({ detail, onRetry }: PreviewErrorCardProps) {
	const t = useScopedT("editor");
	return (
		<div className={styles.failure} role="alert" data-testid="preview-error-card">
			<div>
				<p>{t("preview.mediaError.title")}</p>
				<p>{t("preview.mediaError.description")}</p>
				{detail ? <code>{t("preview.mediaError.detail", { detail })}</code> : null}
				<button type="button" className="pill" onClick={onRetry}>
					{t("preview.mediaError.retry")}
				</button>
			</div>
		</div>
	);
}
