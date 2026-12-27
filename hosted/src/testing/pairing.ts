// Ether's adapter pairing, as a test double: Quick Connect, one-time codes, and the rule that a
// pairing request makes one pairing call and nothing else.
//
// Shapes and limits are Ether's at the pin (`docs/upstream/contract.md`, "Device pairing on a token
// adapter"): `internal/app/frontend_adapter.go`, `PairingCall`; `internal/identity/quickconnect.go`;
// `internal/plugins/host_pairing.go`, `WithFrontendPairing`.

import type { Host, PairingDevice, PairingPoll, PairingRequest } from "../host.ts";
import { PAIRING_CODE_LENGTH } from "../romm/pairing.ts";

/** The lengths `ExchangeAdapterCode` accepts (`MinAdapterCodeLength`, `MaxAdapterCodeLength`). */
const CODE_LENGTHS = { min: 6, max: 10 };

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** Ether's guest fault for a refused call (`ErrPermissionDenied` reaches the guest as `forbidden`). */
function forbidden(message: string): Error {
  return Object.assign(new Error(`forbidden: ${message}`), { code: "forbidden" });
}

function invalid(message: string): Error {
  return Object.assign(new Error(`invalid_input: ${message}`), { code: "invalid_input" });
}

interface Pending {
  code: string;
  device: PairingDevice;
  /** The viewer who approved, once someone has. */
  approvedBy?: number;
  expired: boolean;
}

/** Quick Connect and one-time codes for one adapter surface. */
export class PairingDouble {
  /** Approve every request at once: the compat fixture's stand-in for a person who always says yes. */
  autoApprove = false;
  /** Accept any one-time code: the compat fixture's stand-in for a code made on Connect apps. */
  acceptAnyCode = false;
  /** Every device a request was opened for, in order. */
  readonly initiated: PairingDevice[] = [];
  /** Each token minted, to the viewer it belongs to. */
  readonly tokens = new Map<string, number>();

  private readonly pending = new Map<string, Pending>();
  private readonly codes = new Map<string, number>();
  private counter = 0;

  initiate(device: PairingDevice): PairingRequest {
    const id = typeof device?.deviceId === "string" ? device.deviceId.trim() : "";
    if (id === "" || device.deviceId.length > 256) throw invalid("deviceId must be 1 to 256 characters");
    if ((device.deviceName ?? "").length > 256 || (device.client ?? "").length > 256 || (device.version ?? "").length > 128) {
      throw invalid("a device field is too long");
    }
    this.initiated.push({ ...device });
    this.counter += 1;
    const code = this.word(6);
    // 32 random bytes, base64url without padding, in Ether: 43 characters.
    const secret = `s${String(this.counter).padStart(42, "0")}`;
    this.pending.set(secret, { code, device: { ...device }, expired: false });
    return { code, secret, expiresAt: new Date(Date.now() + 10 * 60_000).toISOString() };
  }

  poll(secret: string): PairingPoll {
    if (typeof secret !== "string" || secret === "" || secret.length > 128) throw invalid("secret");
    const request = this.pending.get(secret);
    if (request === undefined || request.expired) return { status: "expired" };
    if (this.autoApprove && request.approvedBy === undefined) request.approvedBy = 1;
    if (request.approvedBy === undefined) return { status: "pending" };
    // The approved poll consumes the request and mints the grant.
    this.pending.delete(secret);
    return { status: "approved", token: this.mint(request.approvedBy) };
  }

  /** A signed-in person approves the request showing `code` (Connect apps). */
  approve(code: string, viewer = 1): void {
    const request = [...this.pending.values()].find((entry) => entry.code === code);
    if (request === undefined) throw new Error(`no pending request shows ${code}`);
    request.approvedBy = viewer;
  }

  /** The request showing `code` runs out. */
  expire(code: string): void {
    for (const request of this.pending.values()) if (request.code === code) request.expired = true;
  }

  /** A one-time code made on Connect apps for `viewer`: the manifest's `pairingCodeLength`, valid once. */
  makeCode(viewer = 1): string {
    const code = this.word(PAIRING_CODE_LENGTH);
    this.codes.set(code, viewer);
    return code;
  }

  exchangeCode(code: string): { token: string } {
    if (typeof code !== "string" || code === "" || code.length > 128) throw invalid("code");
    if (code.length < CODE_LENGTHS.min || code.length > CODE_LENGTHS.max) throw forbidden("permission denied");
    const viewer = this.codes.get(code) ?? (this.acceptAnyCode ? 1 : undefined);
    if (viewer === undefined) throw forbidden("permission denied");
    this.codes.delete(code);
    return { token: this.mint(viewer) };
  }

  private mint(viewer: number): string {
    this.counter += 1;
    const token = `eth_${String(this.counter).padStart(16, "0")}`;
    this.tokens.set(token, viewer);
    return token;
  }

  private word(length: number): string {
    let out = "";
    let n = this.counter * 7919 + this.pending.size + this.codes.size + 1;
    for (let i = 0; i < length; i += 1) {
      out += ALPHABET[n % ALPHABET.length];
      n = Math.floor(n / ALPHABET.length) + i * 31 + 3;
    }
    return out;
  }
}

/**
 * The host a pairing request sees: every service refused except one pairing call
 * (`WithFrontendPairing`). Wrap the host before dispatching a `/.pairing/…` request, so a route that
 * reaches for KV or the log fails here as it would in Ether.
 */
export function pairingOnly(host: Host): Host {
  let spent = false;
  const once = <T>(call: () => T): T => {
    if (spent) throw forbidden("a pairing request may make one pairing call");
    spent = true;
    return call();
  };
  // Over a copy of the real service, so a spread of it (`withWriteRetry`) still names every method.
  const refuse = (service: string, real: unknown): unknown =>
    new Proxy(
      typeof real === "object" && real !== null ? { ...(real as object) } : {},
      {
        get: (_target, name) => {
          if (name === "then") return undefined;
          return () => {
            throw forbidden(`${service}.${String(name)} is refused on a pairing path`);
          };
        },
      },
    );
  return new Proxy(host, {
    get: (target, name) => {
      if (name !== "frontend") return refuse(String(name), Reflect.get(target, name));
      const frontend = target.frontend;
      return {
        streamURL: () => {
          throw forbidden("frontend.streamURL is refused on a pairing path");
        },
        quickConnect: {
          initiate: (device: PairingDevice) => once(() => frontend.quickConnect.initiate(device)),
          poll: (secret: string) => once(() => frontend.quickConnect.poll(secret)),
        },
        exchangeCode: (code: string) => once(() => frontend.exchangeCode(code)),
      };
    },
  });
}

/**
 * The host a public request sees: every call refused (`hostBridge.CallHost` with
 * `WithFrontendPublic`, `internal/plugins/hosted.go`). Wrap the host before dispatching a
 * `/.public/…` request, so a route that reaches for anything fails here as it would in Ether.
 */
export function publicOnly(host: Host): Host {
  return new Proxy(host, {
    get: (target, name) => {
      const real = Reflect.get(target, name);
      return new Proxy(typeof real === "object" && real !== null ? { ...(real as object) } : {}, {
        get: (_inner, member) => {
          if (member === "then") return undefined;
          return () => {
            throw forbidden(`${String(name)}.${String(member)}: public adapter paths cannot call host services`);
          };
        },
      });
    },
  });
}
