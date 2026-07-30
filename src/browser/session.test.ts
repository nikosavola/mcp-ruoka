import { describe, expect, test } from "bun:test";
import { getBuildNumber, isBrowserLaunched, isPageOpen } from "./session.ts";

// These accessors back the /healthz endpoint and must never initialize
// anything themselves — only report state left behind by getPage()/
// getContext(). No test in this file calls getPage()/getContext()/
// resetSession(), so module state stays at its untouched startup default;
// deliberately no mock.module() here to avoid the cross-file leak in Bun
// 1.3.14 (see project CLAUDE.md).
describe("read-only health accessors", () => {
	test("report unlaunched state without triggering a launch", () => {
		expect(isBrowserLaunched()).toBe(false);
		expect(isPageOpen()).toBe(false);
		expect(getBuildNumber()).toBeNull();
	});
});
