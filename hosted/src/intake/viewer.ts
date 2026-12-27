// Who a request is: the Ether Viewer its token was minted for (ADR-0085).
//
// Ether's adapter proxy resolves the token and passes the viewer on as `X-Ether-Viewer`, the viewer's
// numeric id, and never copies an inbound `X-Ether-*` (`frontendadapter/headers.go`,
// docs/upstream/contract.md). Everything a person keeps here (devices, saves, states, sync marks,
// collections) is filed under that viewer, and RomM's `user_id` is that id.

/** Why a request was refused: nothing here is kept for nobody, so a request needs a signed-in viewer. */
export class NoViewer extends Error {
  constructor(what = "this") {
    super(`${what} needs a signed-in viewer`);
    this.name = "NoViewer";
  }
}

/**
 * A signed-in viewer: who a request is, resolved once per request (`Context.viewer`). There is no
 * empty one, so a store given a `Viewer` always has someone to file under.
 */
export class Viewer {
  readonly id: string;

  private constructor(id: string) {
    this.id = id;
  }

  /** The viewer with this id, or null for none. */
  static signedIn(id: string): Viewer | null {
    const trimmed = id.trim();
    return trimmed === "" ? null : new Viewer(trimmed);
  }

  /** The request's viewer: the `X-Ether-Viewer` Ether's proxy resolved from the token, or null. */
  static of(headers: Record<string, string | undefined>): Viewer | null {
    return Viewer.signedIn(headers["x-ether-viewer"] ?? "");
  }

  /** The RomM user id this viewer is ({@link rommUserId}). */
  get userId(): number {
    return rommUserId(this.id);
  }
}

/**
 * The RomM user id a viewer is: Ether's own viewer id, so it is stable and no two viewers share one.
 * `/api/users/me` answers it, and every save, state and collection a viewer holds carries it as
 * `user_id`. Argosy keys its accounts on it (`RomMAccountRepository`), so two viewers signed in on one
 * device stay two accounts. 0 for a viewer that is not a number, which Ether never sends.
 */
export function rommUserId(viewer: string): number {
  const id = /^\d+$/.test(viewer) ? Number(viewer) : 0;
  return Number.isSafeInteger(id) && id > 0 ? id : 0;
}

/** The name a viewer goes by, as Ether's proxy passes it (`X-Ether-Viewer-Name`), or "". */
export function viewerNameOf(headers: Record<string, string | undefined>): string {
  return (headers["x-ether-viewer-name"] ?? "").trim();
}
