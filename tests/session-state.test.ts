import { vi, describe, it, expect, beforeEach } from "vitest";

// Mock fs with stable handles (vi.hoisted) so the same mock functions survive
// vi.resetModules(), letting each test load a pristine session-state singleton.
const fsMock = vi.hoisted(() => ({
  existsSync: vi.fn(),
  readFileSync: vi.fn(),
  chmodSync: vi.fn(),
  rmSync: vi.fn(),
  mkdirSync: vi.fn(),
  writeFileSync: vi.fn(),
  openSync: vi.fn(() => 3),
  closeSync: vi.fn(),
  fchmodSync: vi.fn(),
  renameSync: vi.fn(),
  readdirSync: vi.fn((): string[] => []),
  statSync: vi.fn(() => ({ mtimeMs: 0 })),
  constants: { O_CREAT: 1, O_TRUNC: 2, O_WRONLY: 4, O_NOFOLLOW: 8 },
}));
vi.mock("fs", () => fsMock);

type StateModule = typeof import("../src/session-state.js");

async function loadState(): Promise<StateModule> {
  vi.resetModules();
  return import("../src/session-state.js");
}

function makeCookie(overrides: Partial<{ domain: string; expires: number; secure: boolean; name: string; value: string }> = {}) {
  return {
    name: "cobalt-session",
    value: "abc123",
    domain: ".dndbeyond.com",
    path: "/",
    expires: Date.now() / 1000 + 3600,
    httpOnly: true,
    secure: true,
    ...overrides,
  };
}

function setSessionFile(content: string | null): void {
  if (content === null) {
    fsMock.existsSync.mockReturnValue(false);
    fsMock.readFileSync.mockReset();
    return;
  }
  fsMock.existsSync.mockReturnValue(true);
  fsMock.readFileSync.mockReturnValue(content);
}

function sessionJson(cookies: object[] = [makeCookie()]): string {
  return JSON.stringify({ cookies });
}

let state: StateModule;

beforeEach(async () => {
  vi.clearAllMocks();
  fsMock.readFileSync.mockReset();
  fsMock.existsSync.mockReset();
  fsMock.writeFileSync.mockReset();
  fsMock.openSync.mockReset();
  fsMock.openSync.mockReturnValue(3);
  fsMock.renameSync.mockReset();
  fsMock.readdirSync.mockReset();
  fsMock.readdirSync.mockReturnValue([]);
  fsMock.statSync.mockReset();
  fsMock.statSync.mockReturnValue({ mtimeMs: 0 }); // long ago
  state = await loadState();
});

describe("isDndBeyondHost", () => {
  it("accepts dndbeyond.com and its subdomains, including a leading dot", () => {
    for (const host of ["dndbeyond.com", ".dndbeyond.com", "www.dndbeyond.com", "auth-service.dndbeyond.com", "DNDBEYOND.COM"]) {
      expect(state.isDndBeyondHost(host)).toBe(true);
    }
  });

  it("rejects lookalikes and other providers", () => {
    for (const host of [
      "notdndbeyond.com", ".notdndbeyond.com", "dndbeyond.com.evil.example",
      "evil.dndbeyond.com.attacker.test", ".google.com", "accounts.google.com",
      ".apple.com", "appleid.apple.com", "signin.wizards.com", "", "https://www.dndbeyond.com",
    ]) {
      expect(state.isDndBeyondHost(host)).toBe(false);
    }
  });
});

describe("third-party credentials are not part of the session", () => {
  function mixedFile(): string {
    return JSON.stringify({
      cookies: [
        makeCookie({ name: "SID", value: "GOOGLE", domain: ".google.com" }),
        makeCookie({ value: "cobalt" }),
        makeCookie({ name: "aid", value: "APPLE", domain: ".apple.com" }),
        makeCookie({ name: "wiz", value: "WIZ", domain: "signin.wizards.com" }),
        makeCookie({ name: "lookalike", value: "EVIL", domain: "dndbeyond.com.evil.example" }),
      ],
      origins: [
        { origin: "https://accounts.google.com", localStorage: [{ name: "token", value: "G" }] },
        { origin: "https://appleid.apple.com", localStorage: [{ name: "token", value: "A" }] },
        { origin: "https://www.dndbeyond.com", localStorage: [{ name: "theme", value: "dark" }] },
        { origin: "not a url", localStorage: [{ name: "x", value: "y" }] },
      ],
    });
  }

  it("drops them from memory and rewrites the file without changing generation", () => {
    let file = mixedFile();
    fsMock.existsSync.mockReturnValue(true);
    fsMock.readFileSync.mockImplementation(() => file);
    // The temp file holds the write until the rename moves it into place.
    let tmp = "";
    fsMock.writeFileSync.mockImplementation((_fd: unknown, data: string) => { tmp = data; });
    fsMock.renameSync.mockImplementation((from: string, to: string) => {
      expect(from).toBe(`${state.SESSION_PATH}.${process.pid}.tmp`);
      expect(to).toBe(state.SESSION_PATH);
      file = tmp;
    });

    const snap = state.captureSession();
    expect(snap.state.kind).toBe("authenticated");
    if (snap.state.kind === "authenticated") {
      expect(snap.state.cookies).toHaveLength(1);
      expect(snap.state.cookies[0].value).toBe("cobalt");
    }

    const saved = JSON.parse(file) as { cookies: Array<{ value: string }>; origins: Array<{ origin: string }> };
    expect(saved.cookies.map(c => c.value)).toEqual(["cobalt"]);
    expect(saved.origins.map(o => o.origin)).toEqual(["https://www.dndbeyond.com"]);
    expect(file).not.toContain("GOOGLE");
    expect(file).not.toContain("APPLE");
    expect(file).not.toContain("WIZ");
    expect(file).not.toContain("EVIL");

    const again = state.captureSession();
    expect(again.generation).toBe(snap.generation);
    expect(again.state).toBe(snap.state);
    expect(fsMock.renameSync).toHaveBeenCalledTimes(1);
  });

  it("does not rename over a session file another process changed or deleted before the rename", () => {
    const original = mixedFile();
    const otherLogin = JSON.stringify({ cookies: [makeCookie({ value: "OTHER_ACCOUNT" })] });
    let file: string | null = original;
    fsMock.existsSync.mockImplementation(() => file !== null);
    fsMock.readFileSync.mockImplementation(() => {
      if (file === null) throw new Error("ENOENT");
      return file;
    });
    // Another process replaces the file (a new ddb_login) while the temp file
    // is being written, i.e. after our read and before our rename.
    fsMock.writeFileSync.mockImplementation(() => { file = otherLogin; });

    const first = state.captureSession();
    expect(fsMock.renameSync).not.toHaveBeenCalled();
    expect(fsMock.rmSync).toHaveBeenCalledWith(`${state.SESSION_PATH}.${process.pid}.tmp`, { force: true });
    expect(file).toBe(otherLogin);
    // In memory: only the D&D Beyond cookie of the file that was read.
    if (first.state.kind === "authenticated") {
      expect(first.state.cookies.map(c => c.value)).toEqual(["cobalt"]);
    } else {
      throw new Error("expected authenticated");
    }

    // The next read observes the other process's file as a new authority.
    const second = state.captureSession();
    expect(second.generation).not.toBe(first.generation);
    if (second.state.kind === "authenticated") {
      expect(second.state.cookies.map(c => c.value)).toEqual(["OTHER_ACCOUNT"]);
    }
    expect(fsMock.renameSync).not.toHaveBeenCalled();

    // A logout (file deleted) between read and rename: the file stays gone.
    state.__resetSessionStateForTests();
    file = original;
    fsMock.writeFileSync.mockImplementation(() => { file = null; });
    vi.mocked(fsMock.rmSync).mockClear();
    state.captureSession();
    expect(fsMock.renameSync).not.toHaveBeenCalled();
    expect(file).toBeNull();
    expect(fsMock.rmSync).toHaveBeenCalledWith(`${state.SESSION_PATH}.${process.pid}.tmp`, { force: true });
  });

  it("removes a stale temp file left by a dead process before the rewrite, never this process's or a live one's (minors C #3)", () => {
    let file = mixedFile();
    fsMock.existsSync.mockReturnValue(true);
    fsMock.readFileSync.mockImplementation(() => file);
    let tmp = "";
    fsMock.writeFileSync.mockImplementation((_fd: unknown, data: string) => { tmp = data; });
    fsMock.renameSync.mockImplementation(() => { file = tmp; });
    const DEAD = 999_999_001;
    const LIVE = 999_999_002;
    fsMock.readdirSync.mockReturnValue([
      "session.json", `session.json.${DEAD}.tmp`, `session.json.${LIVE}.tmp`, `session.json.${process.pid}.tmp`,
      "session.json.abc.tmp", "other.json.123.tmp",
    ]);
    const kill = vi.spyOn(process, "kill").mockImplementation(((pid: number) => {
      if (pid === DEAD) throw Object.assign(new Error("no such process"), { code: "ESRCH" });
      return true;
    }) as typeof process.kill);
    try {
      state.captureSession();
    } finally {
      kill.mockRestore();
    }
    const removed = fsMock.rmSync.mock.calls.map(c => String(c[0]));
    expect(removed).toContain(`${state.SESSION_PATH}.${DEAD}.tmp`);
    expect(removed).not.toContain(`${state.SESSION_PATH}.${LIVE}.tmp`);
    expect(removed).not.toContain(`${state.SESSION_PATH}.${process.pid}.tmp`);
    expect(removed.some(p => p.includes("abc") || p.includes("other.json"))).toBe(false);
    expect(fsMock.renameSync).toHaveBeenCalledTimes(1);
  });

  it("keeps a dead pid's temp file modified in the last 10 s: its writer may be in another PID namespace (fix round 1)", () => {
    let file = mixedFile();
    fsMock.existsSync.mockReturnValue(true);
    fsMock.readFileSync.mockImplementation(() => file);
    let tmp = "";
    fsMock.writeFileSync.mockImplementation((_fd: unknown, data: string) => { tmp = data; });
    fsMock.renameSync.mockImplementation(() => { file = tmp; });
    const FRESH = 999_999_011;
    const OLD = 999_999_012;
    fsMock.readdirSync.mockReturnValue([`session.json.${FRESH}.tmp`, `session.json.${OLD}.tmp`]);
    fsMock.statSync.mockImplementation(((p: string) => ({ mtimeMs: p.includes(String(FRESH)) ? Date.now() - 2_000 : Date.now() - 60_000 })) as never);
    const kill = vi.spyOn(process, "kill").mockImplementation((() => {
      throw Object.assign(new Error("no such process"), { code: "ESRCH" });
    }) as typeof process.kill);
    try {
      state.captureSession();
    } finally {
      kill.mockRestore();
    }
    const removed = fsMock.rmSync.mock.calls.map(c => String(c[0]));
    expect(removed).toContain(`${state.SESSION_PATH}.${OLD}.tmp`);
    expect(removed).not.toContain(`${state.SESSION_PATH}.${FRESH}.tmp`);
  });

  it("a failing stale-temp sweep never fails the read or the rewrite", () => {
    let file = mixedFile();
    fsMock.existsSync.mockReturnValue(true);
    fsMock.readFileSync.mockImplementation(() => file);
    fsMock.readdirSync.mockImplementation(() => { throw new Error("EACCES"); });
    let tmp = "";
    fsMock.writeFileSync.mockImplementation((_fd: unknown, data: string) => { tmp = data; });
    fsMock.renameSync.mockImplementation(() => { file = tmp; });
    const snap = state.captureSession();
    expect(snap.state.kind).toBe("authenticated");
    expect(fsMock.renameSync).toHaveBeenCalledTimes(1);
  });

  it("keeps only the D&D Beyond cookies in memory when the rewrite fails, and retries without churning", () => {
    const file = mixedFile();
    fsMock.existsSync.mockReturnValue(true);
    fsMock.readFileSync.mockReturnValue(file);
    // writeSessionFile opens its temp file with openSync on POSIX only.
    const tempWrite = process.platform === "win32" ? fsMock.writeFileSync : fsMock.openSync;
    tempWrite.mockImplementation(() => { throw new Error("EACCES"); });

    const first = state.captureSession();
    const second = state.captureSession();
    expect(second.generation).toBe(first.generation);
    if (first.state.kind === "authenticated") {
      expect(first.state.cookies).toHaveLength(1);
      expect(first.state.cookies[0].value).toBe("cobalt");
    }
    expect(fsMock.renameSync).not.toHaveBeenCalled();
    expect(tempWrite).toHaveBeenCalledTimes(2);
  });
});

describe("captureSession", () => {
  it("returns anonymous(missing) when no file exists", () => {
    setSessionFile(null);
    const snap = state.captureSession();
    expect(snap.state.kind).toBe("anonymous");
    if (snap.state.kind === "anonymous") expect(snap.state.reason).toBe("missing");
  });

  it("returns an authenticated, frozen snapshot when the file is valid", () => {
    setSessionFile(sessionJson());
    const snap = state.captureSession();
    expect(snap.state.kind).toBe("authenticated");
    if (snap.state.kind === "authenticated") {
      expect(snap.state.cookies).toHaveLength(1);
      expect(Object.isFrozen(snap.state.cookies)).toBe(true);
    }
    expect(Object.isFrozen(snap)).toBe(true);
  });

  it("returns anonymous(malformed) on unparseable content", () => {
    setSessionFile("{ this is not json");
    const snap = state.captureSession();
    expect(snap.state.kind).toBe("anonymous");
    if (snap.state.kind === "anonymous") expect(snap.state.reason).toBe("malformed");
  });

  it.each([
    ["null", "null"], ["an array", "[]"], ["a number", "42"], ["a string", '"cookies"'],
    ["an object without cookies", "{}"], ["an object whose cookies is not an array", '{"cookies":"x"}'],
    ["an object whose cookies is null", '{"cookies":null}'],
  ])("returns anonymous(malformed) for %s, and leaves the file alone (minors C #1)", (_label, content) => {
    setSessionFile(content);
    const snap = state.captureSession();
    expect(snap.state.kind).toBe("anonymous");
    if (snap.state.kind === "anonymous") expect(snap.state.reason).toBe("malformed");
    expect(fsMock.openSync).not.toHaveBeenCalled();
    expect(fsMock.renameSync).not.toHaveBeenCalled();
  });

  it("an object with an empty cookies array is still a session (no credentials to send)", () => {
    setSessionFile('{"cookies":[]}');
    expect(state.captureSession().state.kind).toBe("authenticated");
  });

  it("returns anonymous(unreadable) when the read throws", () => {
    fsMock.existsSync.mockReturnValue(true);
    fsMock.readFileSync.mockImplementation(() => { throw new Error("EACCES"); });
    const snap = state.captureSession();
    expect(snap.state.kind).toBe("anonymous");
    if (snap.state.kind === "anonymous") expect(snap.state.reason).toBe("unreadable");
  });
});

describe("boundary re-check & parsed reuse", () => {
  it("re-reads the file on every capture but reuses the parsed state when unchanged", () => {
    setSessionFile(sessionJson());
    const a = state.captureSession();
    const b = state.captureSession();
    const c = state.captureSession();
    // Boundary check: the file is re-read every time.
    expect(fsMock.readFileSync).toHaveBeenCalledTimes(3);
    // Same generation, and the parsed state object is reused (JSON.parse skipped).
    expect(a.generation).toBe(b.generation);
    expect(b.generation).toBe(c.generation);
    expect(a.state).toBe(b.state);
    expect(b.state).toBe(c.state);
  });
});

describe("transition detection", () => {
  it("advances the generation and aborts the old snapshot on deletion", () => {
    setSessionFile(sessionJson());
    const snap1 = state.captureSession();
    expect(snap1.signal.aborted).toBe(false);

    setSessionFile(null);
    const snap2 = state.captureSession();

    expect(snap2.generation).not.toBe(snap1.generation);
    expect(snap1.signal.aborted).toBe(true);
    expect(snap1.signal.reason).toBeInstanceOf(state.SessionChangedError);
  });

  it("detects an EQUAL-LENGTH content change (content compare, not size)", () => {
    const a = sessionJson([makeCookie({ value: "AAAAAA" })]);
    const b = sessionJson([makeCookie({ value: "BBBBBB" })]);
    expect(a.length).toBe(b.length); // same size — mtime/size alone would miss this

    setSessionFile(a);
    const snap1 = state.captureSession();
    setSessionFile(b);
    const snap2 = state.captureSession();

    expect(snap2.generation).not.toBe(snap1.generation);
  });

  it("does not churn the generation while the file is unchanged", () => {
    setSessionFile(null);
    const g1 = state.captureSession().generation;
    const g2 = state.captureSession().generation;
    expect(g1).toBe(g2);
  });
});

describe("assertSessionCurrent", () => {
  it("passes for a current snapshot", () => {
    setSessionFile(sessionJson());
    const snap = state.captureSession();
    expect(() => state.assertSessionCurrent(snap)).not.toThrow();
  });

  it("throws SessionChangedError after the file is deleted", () => {
    setSessionFile(sessionJson());
    const snap = state.captureSession();
    setSessionFile(null);
    expect(() => state.assertSessionCurrent(snap)).toThrow(state.SessionChangedError);
  });

  it("throws SessionChangedError after the file is replaced (different account)", () => {
    setSessionFile(sessionJson([makeCookie({ value: "accountA" })]));
    const snap = state.captureSession();
    setSessionFile(sessionJson([makeCookie({ value: "accountB" })]));
    expect(() => state.assertSessionCurrent(snap)).toThrow(state.SessionChangedError);
  });
});

describe("onSessionInvalidated", () => {
  it("fires registered hooks on invalidation and stops after unsubscribe", () => {
    const hook = vi.fn();
    const unsubscribe = state.onSessionInvalidated(hook);

    state.invalidateSessionState();
    expect(hook).toHaveBeenCalledTimes(1);

    unsubscribe();
    state.invalidateSessionState();
    expect(hook).toHaveBeenCalledTimes(1); // no further calls
  });
});

describe("revokeSession", () => {
  it("removes the saved file, blocks new authority, and awaits async cleanup", async () => {
    setSessionFile(sessionJson());
    state.captureSession(); // warm authority

    const order: string[] = [];
    state.onSessionInvalidated(() => {
      order.push("sync-detach");
      return new Promise<void>((resolve) => setTimeout(() => { order.push("async-cleanup"); resolve(); }, 5));
    });

    await state.revokeSession();

    expect(fsMock.rmSync).toHaveBeenCalledWith(state.SESSION_PATH, { force: true });
    expect(order).toEqual(["sync-detach", "async-cleanup"]);

    // Even though the fs mock still reports the file as present, authority is
    // blocked until a fresh login clears the revoke.
    const snap = state.captureSession();
    expect(snap.state.kind).toBe("anonymous");
    if (snap.state.kind === "anonymous") expect(snap.state.reason).toBe("revoked");
  });

  it("reports a specific cleanup error when an async hook rejects", async () => {
    setSessionFile(sessionJson());
    state.onSessionInvalidated(() => Promise.reject(new Error("browser refused to close")));
    await expect(state.revokeSession()).rejects.toThrow(/browser refused to close/);
  });

  it("resolves cleanly when already logged out (file missing)", async () => {
    setSessionFile(null);
    await expect(state.revokeSession()).resolves.toBeUndefined();
    // force:true means rmSync does not throw on a missing file.
    expect(fsMock.rmSync).toHaveBeenCalledWith(state.SESSION_PATH, { force: true });
  });

  it("clearRevoked re-enables authority (fresh login path)", async () => {
    setSessionFile(sessionJson());
    await state.revokeSession();
    expect(state.captureSession().state.kind).toBe("anonymous");

    state.clearRevoked();
    setSessionFile(sessionJson());
    expect(state.captureSession().state.kind).toBe("authenticated");
  });
});

describe("assertSessionUnchanged (carry-over (bs): consumers that also work signed out)", () => {
  it("an anonymous snapshot taken while revoked stays current until the generation moves", async () => {
    setSessionFile(sessionJson());
    state.captureSession();
    await state.revokeSession();
    const snap = state.captureSession();
    expect(snap.state.kind).toBe("anonymous");
    expect(() => state.assertSessionCurrent(snap)).toThrow(state.SessionChangedError); // unchanged
    expect(() => state.assertSessionUnchanged(snap)).not.toThrow();

    // A sign-in clears the revoke and moves the generation.
    state.clearRevoked();
    state.invalidateSessionState();
    expect(() => state.assertSessionUnchanged(snap)).toThrow(state.SessionChangedError);
  });

  it("an authenticated snapshot from before the revoke is refused", async () => {
    setSessionFile(sessionJson());
    const before = state.captureSession();
    expect(before.state.kind).toBe("authenticated");
    await state.revokeSession();
    expect(() => state.assertSessionUnchanged(before)).toThrow(state.SessionChangedError);
  });

  it("an authenticated snapshot is refused while the revoke flag is up, even at the current generation", async () => {
    setSessionFile(sessionJson());
    const snap = state.captureSession();
    expect(() => state.assertSessionUnchanged(snap)).not.toThrow();
    await state.revokeSession();
    // Defence in depth: no real snapshot is both authenticated and of a revoked generation.
    const forged = { ...snap, generation: state.captureSession().generation };
    expect(() => state.assertSessionUnchanged(forged)).toThrow(state.SessionChangedError);
  });

  it("an account change (file replaced) is refused like assertSessionCurrent", () => {
    setSessionFile(sessionJson());
    const snap = state.captureSession();
    setSessionFile(sessionJson([makeCookie({ value: "OTHER" })]));
    expect(() => state.assertSessionUnchanged(snap)).toThrow(state.SessionChangedError);
  });
});

describe("rethrowSessionChange", () => {
  it("rethrows a SessionChangedError itself or anywhere in the cause chain, and nothing else", async () => {
    const { rethrowSessionChange, SessionChangedError } = await loadState();
    const changed = new SessionChangedError();
    expect(() => rethrowSessionChange(changed)).toThrow(changed);
    const wrapped = new Error("outer", { cause: new TypeError("fetch failed", { cause: changed }) });
    expect(() => rethrowSessionChange(wrapped)).toThrow(changed);
    expect(() => rethrowSessionChange(new Error("down", { cause: new Error("ECONNRESET") }))).not.toThrow();
    expect(() => rethrowSessionChange("not an error")).not.toThrow();
    expect(() => rethrowSessionChange(undefined)).not.toThrow();
  });

  it("stops after 8 links, so a cause cycle ends", async () => {
    const { rethrowSessionChange, SessionChangedError } = await loadState();
    const a = new Error("a");
    const b = new Error("b", { cause: a });
    (a as { cause?: unknown }).cause = b; // a ⇄ b
    expect(() => rethrowSessionChange(a)).not.toThrow();
    // Depth 8 is the last link read: the 8th is found, the 9th is not.
    const chain = (depth: number) => {
      let e: Error = new SessionChangedError();
      for (let i = 1; i < depth; i++) e = new Error(`link ${i}`, { cause: e });
      return e;
    };
    expect(() => rethrowSessionChange(chain(8))).toThrow(SessionChangedError);
    expect(() => rethrowSessionChange(chain(9))).not.toThrow();
  });
});
