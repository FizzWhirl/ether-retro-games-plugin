// PROTOTYPE. Which package this bundle is: the listing one brings no source but TIC-80 and asks source plugins instead.
declare const __LISTING__: boolean | undefined;
export const LISTING: boolean = typeof __LISTING__ !== "undefined" && __LISTING__ === true;
