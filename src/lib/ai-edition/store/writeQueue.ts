// Whole-document writes run one at a time. Each task reads the store when its turn
// comes, after the previous save has landed, so two of them can never build on the
// same document and drop each other's change.

let tail: Promise<unknown> = Promise.resolve();

export function enqueueDocumentWrite<T>(task: () => Promise<T> | T): Promise<T> {
	const run = tail.then(task);
	// A failure belongs to its caller. The next task still runs.
	tail = run.catch(() => undefined);
	return run;
}
