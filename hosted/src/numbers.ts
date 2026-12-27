/**
 * A whole number with thousands separators: 22419 as "22,419".
 *
 * `Number.prototype.toLocaleString` does not group digits inside Ether's guest (QuickJS has no
 * locale data; seen 2026-12-01 in a log line, "read 20300 of 22419 members", and in a 507's
 * "10000 files"), though it does under Node, so no test of a message catches it: `test/numbers.test.ts` refuses
 * the call anywhere in `src` instead.
 */
export function grouped(value: number): string {
  const whole = Math.trunc(value);
  const digits = String(Math.abs(whole)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return whole < 0 ? `-${digits}` : digits;
}

/** A size in bytes for a person: "14.35 GiB", "39.2 MiB". */
export function sizeWords(bytes: number): string {
  const MiB = 1024 * 1024;
  return bytes >= 1024 * MiB ? `${(bytes / (1024 * MiB)).toFixed(2)} GiB` : `${(bytes / MiB).toFixed(1)} MiB`;
}
