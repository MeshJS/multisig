import { readFileSync } from "fs";
import { join } from "path";
import { reloadHomeAfterLogout } from "@/lib/auth/clearClientWalletState";

/**
 * Logout must end in exactly one full-page navigation to "/". The old
 * push-then-timed-reload pair left a 1 s timer that fired into the next page
 * the user opened and dragged them back to "/".
 */

const LOGOUT_HANDLERS = [
  "src/components/common/overall-layout/user-drop-down.tsx",
  "src/components/common/overall-layout/mobile-wrappers/user-dropdown-wrapper.tsx",
  "src/components/common/overall-layout/mobile-wrappers/logout-wrapper.tsx",
];

type FakeWindow = {
  location: { assign: jest.Mock; replace: jest.Mock };
};

function installWindow(): FakeWindow {
  const fake: FakeWindow = {
    location: { assign: jest.fn(), replace: jest.fn() },
  };
  (globalThis as unknown as { window: FakeWindow }).window = fake;
  return fake;
}

afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
  jest.useRealTimers();
});

describe("reloadHomeAfterLogout", () => {
  it("does one hard navigation to / and schedules nothing afterwards", () => {
    jest.useFakeTimers();
    const fake = installWindow();

    reloadHomeAfterLogout();

    expect(fake.location.replace).toHaveBeenCalledTimes(1);
    expect(fake.location.replace).toHaveBeenCalledWith("/");
    // Replacing, not pushing, keeps the logged-in page out of history and the
    // back-forward cache, so Back cannot restore the ended session.
    expect(fake.location.assign).not.toHaveBeenCalled();
    // No follow-up reload waiting to interrupt the next navigation.
    expect(jest.getTimerCount()).toBe(0);
  });

  it("is a no-op during server rendering", () => {
    expect(typeof window).toBe("undefined");
    expect(() => reloadHomeAfterLogout()).not.toThrow();
  });
});

describe.each(LOGOUT_HANDLERS)("logout handler %s", (file) => {
  const source = readFileSync(join(process.cwd(), file), "utf8");

  it("clears persisted wallet state and ends with the single hard navigation", () => {
    expect(source).toContain("clearClientWalletState()");
    expect(source).toContain("reloadHomeAfterLogout()");
  });

  it("navigates only after the session cookie DELETE has been awaited", () => {
    const deleteAt = source.indexOf('await fetch("/api/auth/wallet-session"');
    expect(deleteAt).toBeGreaterThanOrEqual(0);
    expect(source.indexOf("reloadHomeAfterLogout()")).toBeGreaterThan(deleteAt);
  });

  it("has no client push to / and no delayed or second reload", () => {
    expect(source).not.toMatch(/router\.reload\(/);
    expect(source).not.toMatch(/location\.reload\(/);
    expect(source).not.toMatch(/setTimeout\(/);
    expect(source).not.toMatch(/router\.push\(\s*["']\/["']\s*\)/);
    expect(source).not.toMatch(/pathname:\s*["']\/["']/);
  });
});
