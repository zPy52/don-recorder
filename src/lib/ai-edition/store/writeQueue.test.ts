import { expect, it } from "vitest";
import { enqueueDocumentWrite } from "./writeQueue";

it("runs writes one after the other, and a failed one does not stop the next", async () => {
	const order: string[] = [];
	const first = enqueueDocumentWrite(async () => {
		await new Promise((resolve) => setTimeout(resolve, 10));
		order.push("first");
		throw new Error("no");
	});
	const second = enqueueDocumentWrite(async () => {
		order.push("second");
		return 2;
	});
	await expect(first).rejects.toThrow("no");
	await expect(second).resolves.toBe(2);
	expect(order).toEqual(["first", "second"]);
});
