// @vitest-environment jsdom
// `isModalOpen` is only as good as the attribute it looks for, so it is asserted against the
// real dialog: the export one, the only modal the viewer has.

import "@testing-library/jest-dom";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ExportDialog } from "@/components/viewer/ExportDialog";
import { isModalOpen } from "./modalGuard";
import { createEmptyDocument } from "./schema";

afterEach(cleanup);

describe("isModalOpen", () => {
	it("is true exactly while a dialog is open", () => {
		const { rerender } = render(<div>the viewer</div>);
		expect(isModalOpen()).toBe(false);

		rerender(
			<ExportDialog
				document={createEmptyDocument({ title: "Take", projectId: "take" })}
				onClose={() => undefined}
				onStart={async () => true}
			/>,
		);
		expect(isModalOpen()).toBe(true);

		rerender(<div>the viewer</div>);
		expect(isModalOpen()).toBe(false);
	});
});
